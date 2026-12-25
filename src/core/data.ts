import { dataPath, dataPrefix } from "./data-path.js";
import type { DataStore } from "./store.js";

type Source = Pick<DataStore, "readData" | "headData" | "listData">;

/** Runtime capability. The caller must consume or destroy a returned stream. */
export class DataReader {
  readonly #store: Source;

  constructor(store: Source) {
    this.#store = store;
  }

  async read(path: string) {
    return (await this.#store.readData(dataPath(path)))?.body;
  }

  async exists(path: string) {
    return Boolean(await this.#store.headData(dataPath(path)));
  }

  list(prefix = "") {
    return this.#store.listData(dataPrefix(prefix));
  }
}
