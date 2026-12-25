import { cp, mkdir } from 'node:fs/promises';

const templates = new URL('../templates/', import.meta.url);
const destination = new URL('../dist/templates/', import.meta.url);

await mkdir(destination, { recursive: true });
for (const name of ['nightwire', 'midnightsun']) {
  await cp(new URL(`${name}/`, templates), new URL(`${name}/`, destination), { recursive: true });
}
