/**
 * 数据接入 examples shown on the settings page (DataIntake), and run as-is by
 * tests/server/dataIntakeExamples.test.ts (PowerShell on Windows CI, curl
 * elsewhere), so what the page shows is known to work.
 */
export const INTAKE_SAMPLE = {
  subject: "您的订单已发货",
  text: "订单号 250-1234567-1234567\n承运商 顺丰\n运单号 SF1234567890123",
};

/** Where the password goes in the examples. */
export const PASSWORD_PLACEHOLDER = "<访问密码>";

export function intakeExamples(base: string, auth: boolean) {
  const { subject, text } = INTAKE_SAMPLE;
  const powershell = [
    // Windows PowerShell 5 sends a string body in the console's code page:
    // send UTF-8 bytes so Chinese arrives intact.
    `$body = @{ subject = "${subject}"; text = "${text.replace(/\n/g, "`n")}" } | ConvertTo-Json`,
    `Invoke-RestMethod -Method Post -Uri "${base}/api/source-records" \``,
    `  -ContentType "application/json; charset=utf-8" \``,
    ...(auth ? [`  -Headers @{ "X-Board-Token" = "${PASSWORD_PLACEHOLDER}" } \``] : []),
    "  -Body ([System.Text.Encoding]::UTF8.GetBytes($body))",
  ].join("\n");
  const curl = [
    `curl -X POST "${base}/api/source-records" \\`,
    '  -H "Content-Type: application/json" \\',
    ...(auth ? [`  -H "X-Board-Token: ${PASSWORD_PLACEHOLDER}" \\`] : []),
    `  -d '${JSON.stringify(INTAKE_SAMPLE)}'`,
  ].join("\n");
  return { powershell, curl };
}
