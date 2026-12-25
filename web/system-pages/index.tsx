import type { ReactNode } from "react";
import type { PageContext, SystemScreen } from "../page-context.js";
import { aboutPage } from "./about.js";
import { accountPage } from "./account.js";
import { goodbyePage } from "./goodbye.js";
import { mainMenuPage } from "./main-menu.js";
import { maintenancePage } from "./maintenance.js";
import { settingsPage } from "./settings.js";
import { welcomePage } from "./welcome.js";

export function systemPage(ctx: PageContext, screen: SystemScreen): ReactNode {
  switch (screen.title) {
    case "Maintenance":
      return maintenancePage(ctx);
    case "Welcome":
      return welcomePage(ctx);
    case "About":
      return aboutPage(ctx);
    case "Goodbye":
      return goodbyePage(ctx);
    case "Register":
    case "Sign in":
    case "Change password":
      return accountPage(ctx, screen);
    case "Main menu":
      return mainMenuPage(ctx, screen);
    case "User settings":
      return settingsPage(ctx);
  }
}
