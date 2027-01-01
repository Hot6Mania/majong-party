/**
 * Entry point for 작연 (雀宴 · Mahjong Party) Authoritative Online Server.
 * Runs cleanly on Node 22/24 LTS (including OCI ARM64 Ampere Docker).
 */

import { OnlinePartyServer } from './onlineServer.ts';

const PORT = Number(process.env.PORT || 8780);
const HOST = process.env.HOST || '0.0.0.0';
const DB_PATH = process.env.DB_PATH || './data/online.sqlite';

const server = new OnlinePartyServer({
  dbPath: DB_PATH,
  adminApiKey: process.env.ADMIN_API_KEY,
  discordReportWebhookUrl: process.env.DISCORD_REPORT_WEBHOOK_URL,
  discordClientId: process.env.DISCORD_CLIENT_ID,
  discordClientSecret: process.env.DISCORD_CLIENT_SECRET,
  discordRedirectUri: process.env.DISCORD_REDIRECT_URI,
  googleClientId: process.env.GOOGLE_CLIENT_ID,
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET,
  googleRedirectUri: process.env.GOOGLE_REDIRECT_URI,
  frontendOrigin: process.env.FRONTEND_ORIGIN,
});

const actualPort = await server.listen(PORT, HOST);
console.log(`[mahjong-party-online] listening on http://${HOST}:${actualPort} (db=${DB_PATH})`);

const shutdown = async (signal: string) => {
  console.log(`[mahjong-party-online] received ${signal}, shutting down cleanly...`);
  await server.close();
  process.exit(0);
};

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
