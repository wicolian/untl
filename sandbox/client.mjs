// One way to call the sandbox from Untl code: the Lambda when UNTL_SANDBOX_FUNCTION is set
// (hosted), otherwise the local runner in this process (box, tests, local operator).
import { runSandbox } from "./run.mjs";

export async function sandbox(request) {
  const name = process.env.UNTL_SANDBOX_FUNCTION;
  if (!name) return runSandbox(request);
  const { LambdaClient, InvokeCommand } = await import("@aws-sdk/client-lambda");
  const client = new LambdaClient({ region: process.env.UNTL_SANDBOX_REGION || process.env.AWS_REGION || "us-east-1" });
  const out = await client.send(
    new InvokeCommand({ FunctionName: name, Payload: Buffer.from(JSON.stringify(request)) }),
  );
  const text = Buffer.from(out.Payload ?? []).toString("utf8");
  if (out.FunctionError) {
    return { ok: false, command: request?.command ?? "", exitCode: 3, durationMs: 0, diagnostics: [], log: text.slice(-20480), error: "The sandbox failed before it could finish. Try again." };
  }
  return JSON.parse(text);
}
