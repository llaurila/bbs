import { fromEnv } from "../storage/s3.js";
import { buildApp } from "./app.js";

try {
  const production = process.env.NODE_ENV === "production";
  const port = Number(process.env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error();
  const app = await buildApp(fromEnv(), { production, web: true });
  await app.listen({ port, host: production ? "0.0.0.0" : "127.0.0.1" });
  console.log(`Nightwire listening on port ${port}`);
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => void app.close());
} catch {
  console.error(
    "Startup failed. Verify port, S3 access and BBS initialization.",
  );
  process.exitCode = 1;
}
