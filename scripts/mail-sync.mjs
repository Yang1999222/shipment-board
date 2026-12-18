/**
 * One-shot QQ/IMAP sync against the running API or in-process DB.
 * Prefer: ensure `npm run server` is up, then:
 *   curl -X POST http://127.0.0.1:43125/api/mail/sync
 */
import "dotenv/config";

const API = process.env.API_BASE || "http://127.0.0.1:43125";

const res = await fetch(`${API}/api/mail/sync`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ limit: Number(process.env.MAIL_SYNC_LIMIT || 30) }),
});
const data = await res.json();
console.log(JSON.stringify(data, null, 2));
if (!data.ok) process.exitCode = 1;
