require('dotenv').config();
const express = require('express');
const axios = require('axios');
const cors = require('cors');

const app = express();
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(cors());

// Custom User-Agent header identifies your app cleanly to Cloudflare/Discord
const DISCORD_HEADERS = {
    'User-Agent': 'LOOT-FleetHub-AuthBot (https://your-site.netlify.app, 1.0.0)'
};

app.post('/api/auth', async (req, res) => {
    const { code } = req.body;

    if (!code) {
        return res.status(400).json({ error: 'Missing authorization code' });
    }

    try {
        // 1. Exchange OAuth Code for Access Token
        const tokenResponse = await axios.post('https://discord.com/api/v10/oauth2/token', 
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

        // 2. Fetch User Profile
        const userResponse = await axios.get('https://discord.com/api/v10/users/@me', {
            headers: { 
                ...DISCORD_HEADERS,
                Authorization: `Bearer ${accessToken}` 
            }
        });

        const user = userResponse.data;

        // 3. Fetch Guild Member Info (Roles) from L.O.O.T. Hub Server
        let roles = [];
        if (process.env.DISCORD_GUILD_ID && process.env.DISCORD_BOT_TOKEN) {
            try {
                const memberResponse = await axios.get(
                    `https://discord.com/api/v10/guilds/${process.env.DISCORD_GUILD_ID}/members/${user.id}`, 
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

        // 4. Send payload back to Unity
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

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`[L.O.O.T. Auth Service] Running on port ${PORT}`));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`[L.O.O.T.] Auth service live on port ${PORT}`));
