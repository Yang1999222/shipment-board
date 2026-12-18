/**
 * Access-password checks before the board starts (launcher, npm run start).
 *
 * Until v1.2.x the page needed VITE_BOARD_API_TOKEN: a copy of the access
 * password built into the page's code, readable by anyone who could open the
 * page. Since v1.3.0 the page asks for the password (登录) and the server keeps
 * a session cookie. Nothing in the page reads VITE_BOARD_API_TOKEN any more, so
 * Vite does not build it in (tests/server/bundleSecrets.test.ts). An older
 * .env may still have it: say it can go.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string[]} warnings for the black window, in Chinese
 */
export function accessWarnings(env = process.env) {
  const warnings = [];
  if (String(env.VITE_BOARD_API_TOKEN || "").trim()) {
    warnings.push(
      "VITE_BOARD_API_TOKEN 已经不用了（v1.3.0 起页面会要求输入访问密码），可以从 .env 里删掉；它不会再被打进页面。",
    );
  }
  return warnings;
}
