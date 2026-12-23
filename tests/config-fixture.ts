import { readFileSync } from "node:fs";
import { configFromTemplate } from "../src/core/config.js";
import type { Config } from "../src/core/types.js";

/** Read the packaged template and generate independent area IDs for each installation. */
export function nightwireTemplate() {
  return JSON.parse(
    readFileSync(
      new URL("../templates/nightwire/system.json", import.meta.url),
      "utf8",
    ),
  );
}

export function nightwireConfig() {
  return configFromTemplate(nightwireTemplate());
}

export function withoutAreaIds(config: Config) {
  const strip = (areas: Config["messageAreas"]) =>
    areas.map(({ id, ...area }) => {
      void id;
      return area;
    });
  return {
    ...config,
    messageAreas: strip(config.messageAreas),
    fileAreas: strip(config.fileAreas),
  };
}

export function sortedNightwireTemplate() {
  const template = nightwireTemplate();
  const byOrder = (a: { order: number }, b: { order: number }) =>
    a.order - b.order;
  return {
    ...template,
    messageAreas: template.messageAreas.toSorted(byOrder),
    fileAreas: template.fileAreas.toSorted(byOrder),
  };
}
