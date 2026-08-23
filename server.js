require('dotenv').config();
const express = require('express');
const axios = require('axios');
const cors = require('cors');

const app = express();
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(cors());
app.use((req, res, next) => {
    console.log(`[INCOMING REQUEST] ${req.method} ${req.url}`);
    next();
});

// Cloudflare Worker Proxy Route (Bypasses Render IP Rate-Limiting)
const DISCORD_API_BASE = 'https://loot-discord-proxy.succs-stuff.workers.dev';

// Custom User-Agent header identifies your app cleanly
const DISCORD_HEADERS = {
    'User-Agent': 'LOOT-FleetHub-AuthBot (https://your-site.netlify.app, 1.0.0)'
};

// ==========================================
// 1. OAuth2 Authentication Route
// ==========================================
app.post('/api/auth', async (req, res) => {
    const { code } = req.body;

    if (!code) {
        return res.status(400).json({ error: 'Missing authorization code' });
    }

    try {
        // Exchange OAuth Code for Access Token via Proxy
        const tokenResponse = await axios.post(`${DISCORD_API_BASE}/oauth2/token`, 
            new URLSearchParams({
                client_id: process.env.DISCORD_CLIENT_ID,
                client_secret: process.env.DISCORD_CLIENT_SECRET,
                grant_type: 'authorization_code',
                code: code,
                redirect_uri: process.env.DISCORD_REDIRECT_URI
            }), {
                headers: { 
                    ...DISCORD_HEADERS,
                    'Content-Type': 'application/x-www-form-urlencoded' 
                }
            }
        );

        const accessToken = tokenResponse.data.access_token;

        // Fetch User Profile via Proxy
        const userResponse = await axios.get(`${DISCORD_API_BASE}/users/@me`, {
            headers: { 
                ...DISCORD_HEADERS,
                Authorization: `Bearer ${accessToken}` 
            }
        });

        const user = userResponse.data;

        // Fetch Guild Member Info (Roles) via Proxy
        let roles = [];
        if (process.env.DISCORD_GUILD_ID && process.env.DISCORD_BOT_TOKEN) {
            try {
                const memberResponse = await axios.get(
                    `${DISCORD_API_BASE}/guilds/${process.env.DISCORD_GUILD_ID}/members/${user.id}`, 
                    {
                        headers: { 
                            ...DISCORD_HEADERS,
                            Authorization: `Bot ${process.env.DISCORD_BOT_TOKEN}` 
                        }
                    }
                );
                roles = memberResponse.data.roles;
            } catch (guildError) {
                console.warn(`User ${user.username} is not in the specified Discord server.`);
            }
        }

        // Send payload back to Unity
        res.json({
            id: user.id,
            username: user.username,
            global_name: user.global_name || user.username,
            avatar: user.avatar 
                ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png` 
                : `https://cdn.discordapp.com/embed/avatars/0.png`,
            roles: roles
        });

    } catch (error) {
        const errorDetails = error.response ? error.response.data : error.message;
        console.error('Auth Error Details:', errorDetails);
        res.status(500).json({ 
            error: 'Failed to exchange token with Discord', 
            details: errorDetails 
        });
    }
});

// ==========================================
// 2. Active Fleet Presence Route (Widget + Bot Hybrid)
// ==========================================
app.get('/api/presence', async (req, res) => {
    try {
        // 1. Fetch live active presences from Discord Widget
        const widgetResponse = await axios.get(
            `https://discord.com/api/v10/guilds/${process.env.DISCORD_GUILD_ID}/widget.json`
        );

        const widgetMembers = widgetResponse.data.members || [];

        if (widgetMembers.length === 0) {
            return res.json({ active_members: [] });
        }

        // Map active IDs and game statuses using String keys
        const activeMap = new Map();
        widgetMembers.forEach(m => {
            const memberId = String(m.id || m.username); // Fallback handling for widget structures
            activeMap.set(memberId, {
                status: m.status || 'online',
                game: m.game ? m.game.name : 'In Sector'
            });
        });

        // 2. Fetch full member data with Bot Token to get avatars and usernames
        const membersResponse = await axios.get(
            `${DISCORD_API_BASE}/guilds/${process.env.DISCORD_GUILD_ID}/members?limit=1000`,
            {
                headers: { 
                    ...DISCORD_HEADERS,
                    Authorization: `Bot ${process.env.DISCORD_BOT_TOKEN}` 
                }
            }
        );

        // Filter and construct final Unity payload matching string IDs
        const activeMembers = membersResponse.data
            .filter(member => {
                const isBot = member.user.bot;
                const memId = String(member.user.id);
                // Also check if username matches if widget strips user IDs
                return !isBot && (activeMap.has(memId) || activeMap.has(member.user.username));
            })
            .map(member => {
                const memId = String(member.user.id);
                const presenceData = activeMap.get(memId) || activeMap.get(member.user.username) || { status: 'online', game: 'In Sector' };

                return {
                    id: member.user.id,
                    username: member.user.username,
                    global_name: member.user.global_name || member.user.username,
                    avatar_url: member.user.avatar 
                        ? `https://cdn.discordapp.com/avatars/${member.user.id}/${member.user.avatar}.png` 
                        : `https://cdn.discordapp.com/embed/avatars/0.png`,
                    status: presenceData.status,
                    current_game: presenceData.game
                };
            });

        res.json({ active_members: activeMembers });
    } catch (error) {
        console.error('Presence Fetch Error:', error.response?.data || error.message);
        res.status(500).json({ active_members: [], error: error.response?.data || error.message });
    }
});

// ==========================================
// Start Server
// ==========================================
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`[L.O.O.T. Auth Service] Running on port ${PORT}`));
