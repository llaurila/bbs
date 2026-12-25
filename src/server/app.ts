import { AuthService } from "../core/auth.js";
import { ConfigService } from "../core/config.js";
import { BrandingService } from "../core/branding.js";
import { MotdService } from "../core/motd.js";
import type { Store } from "../core/store.js";
import { access } from "./access.js";
import { http } from "./http.js";
import { serveWeb } from "./assets.js";
import { content } from "./content.js";

export async function buildApp(
  store: Store,
  {
    production = false,
    web = false,
    root,
  }: { production?: boolean; web?: boolean; root?: string } = {},
) {
  const settings = new ConfigService(store);
  await settings.read();
  const app = await http(production);
  const auth = new AuthService(store);
  const branding = new BrandingService(store);
  const motd = new MotdService(store);
  content(app, store, access(app, settings, auth, branding, production, motd));
  if (web) await serveWeb(app, root);
  return app;
}
