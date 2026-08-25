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
// 2. Active Fleet Presence Route
// ==========================================
app.get('/api/presence', async (req, res) => {
    try {
        const response = await axios.get(
            `${DISCORD_API_BASE}/guilds/${process.env.DISCORD_GUILD_ID}/members?limit=1000`,
            {
                headers: { 
                    ...DISCORD_HEADERS,
                    Authorization: `Bot ${process.env.DISCORD_BOT_TOKEN}` 
                }
            }
        );

        const activeMembers = response.data
            .filter(member => !member.user.bot)
            .map(member => ({
                id: member.user.id,
                username: member.user.username,
                global_name: member.user.global_name || member.user.username,
                avatar_url: member.user.avatar 
                    ? `https://cdn.discordapp.com/avatars/${member.user.id}/${member.user.avatar}.png` 
                    : `https://cdn.discordapp.com/embed/avatars/0.png`,
                status: 'online',
                current_game: 'In Sector'
            }));

        res.json({ active_members: activeMembers });
    } catch (error) {
        console.error('Presence Fetch Error:', error.response?.data || error.message);
        res.status(500).json({ active_members: [], error: error.response?.data || error.message });
    }
});

// ==========================================
// 3. Dynamic Assistance / Distress Route
// ==========================================
const ROLE_MAP = {
    medic: '1539428421224894504',
    support: '1539428519245914123',
    force: '1539428276055842907'
};

app.post('/api/request-assistance', async (req, res) => {
    try {
        const { roleType, region, server, system, description, requester } = req.body;

        console.log(`[DISPATCH DEBUG] Incoming payload:`, { roleType, requester, region });

        if (!roleType) {
            return res.status(400).json({ success: false, error: "Missing 'roleType' parameter." });
        }

        const normalizedType = roleType.toLowerCase().trim();
        const roleId = ROLE_MAP[normalizedType];
        const rolePing = roleId ? `<@&${roleId}>` : '@here';

        // 1. Resolve Target Channel ID
        const channelMap = {
            medic: process.env.DISCORD_CHANNEL_MEDIC?.trim(),
            force: process.env.DISCORD_CHANNEL_FORCE?.trim(),
            support: process.env.DISCORD_CHANNEL_SUPPORT?.trim()
        };

        const targetChannelId = channelMap[normalizedType] || process.env.DISCORD_CHANNEL_ID?.trim();

        console.log(`[DISPATCH DEBUG] Normalized Type: '${normalizedType}' | Target Channel ID: '${targetChannelId}'`);

        // 2. Build Discord Embed Payload
        const embedPayload = {
            content: `🚨 **DISTRESS CALL RECEIVED** ${rolePing}`,
            embeds: [{
                title: `OPERATIONAL ASSISTANCE REQUESTED [${normalizedType.toUpperCase()}]`,
                color: normalizedType === 'medic' ? 0xFF0000 : normalizedType === 'force' ? 0xFF5500 : 0x00FFFF,
                fields: [
                    { name: "Requester", value: requester || "Unknown Operative", inline: true },
                    { name: "Region", value: region || "N/A", inline: true },
                    { name: "Server / Shard", value: server || "N/A", inline: true },
                    { name: "System / POI", value: system || "Stanton", inline: true },
                    { name: "Situation Details", value: description || "Immediate support requested." }
                ],
                footer: { text: "L.O.O.T. Dispatch Overlay System" },
                timestamp: new Date().toISOString()
            }],
            allowed_mentions: {
                roles: roleId ? [roleId] : []
            }
        };

        // 3. Dispatch Attempt
        if (targetChannelId && targetChannelId !== 'undefined' && targetChannelId.length > 5) {
            const discordUrl = `https://discord.com/api/v10/channels/${targetChannelId}/messages`;
            console.log(`[DISPATCH DEBUG] Requesting Direct Discord API: ${discordUrl}`);

            await axios.post(discordUrl, embedPayload, {
                headers: {
                    'User-Agent': 'LOOT-FleetHub-AuthBot (https://your-site.netlify.app, 1.0.0)',
                    'Authorization': `Bot ${process.env.DISCORD_BOT_TOKEN?.trim()}`,
                    'Content-Type': 'application/json'
                }
            });
        } else if (process.env.DISCORD_DISPATCH_WEBHOOK_URL) {
            console.log(`[DISPATCH DEBUG] Channel ID missing. Routing to Webhook Fallback.`);
            await axios.post(process.env.DISCORD_DISPATCH_WEBHOOK_URL.trim(), embedPayload);
        } else {
            return res.status(400).json({ 
                success: false, 
                error: `No valid Channel ID configured for role '${normalizedType}' and no Webhook URL set.` 
            });
        }

        return res.json({ success: true, message: `Assistance request dispatched for [${normalizedType.toUpperCase()}].` });

    } catch (error) {
        const errorDetails = error.response ? error.response.data : error.message;
        console.error("[DISPATCH DEBUG] Full Error Details:", JSON.stringify(errorDetails));
        return res.status(500).json({ success: false, error: errorDetails });
    }
});

// ==========================================
// Start Server
// ==========================================
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`[L.O.O.T. Auth Service] Running on port ${PORT}`));
