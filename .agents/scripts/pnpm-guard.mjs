import fs from "node:fs";

function respond(decision, reason) {
  const out = reason ? { decision, reason } : { decision };
  process.stdout.write(JSON.stringify(out));
  process.exit(0);
}

let payload = {};
try {
  const raw = fs.readFileSync(0, "utf8").trim();
  if (raw) payload = JSON.parse(raw);
} catch {
  respond("allow");
}

const cmd = String(payload?.toolCall?.args?.CommandLine ?? "");
if (!cmd) {
  respond("allow");
}

const forbiddenPkgManager = /(?:^|[;&|]\s*)(?:npm|yarn|npx)(?:\.cmd|\.exe)?(?=\s|$)/m;

if (forbiddenPkgManager.test(cmd)) {
  respond(
    "deny",
    "Guardrail Matacos Deportes (AGENTS.md): Prohibido usar npm, yarn o npx. Usá exclusivamente 'pnpm' (o 'pnpm dlx' en lugar de npx)."
  );
}

respond("allow");
