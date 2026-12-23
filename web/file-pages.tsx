import type { ReactNode } from "react";
import type { FileInfo } from "../src/core/types.js";
import { Failure, Fields, Key } from "./terminal.js";
import {
  digit,
  filesPath,
  text,
  type FileScreen,
  type PageContext,
} from "./page-context.js";

export function filePage(ctx: PageContext, screen: FileScreen): ReactNode {
  const { config, go, api, run, areas, files, date } = ctx;
  switch (screen.title) {
    case "Files":
    case "File details":
    case "Upload file": {
      const { directory } = screen;
      const { area, files: entries } = directory;
      const back = () => go({ title: "Files", directory });
      if (screen.title === "Upload file")
        return (
          <Fields
            back={back}
            label="Upload"
            submit={(data) =>
              run(async () => {
                const file = data.get("file") as File;
                if (file.size > config.maxUploadBytes)
                  throw new Failure("File too large", 413);
                const query = new URLSearchParams({
                  filename: file.name,
                  description: text(data, "description"),
                });
                const info = await api<FileInfo>(
                  filesPath(area) + "?" + query,
                  file,
                );
                go({
                  title: "File details",
                  directory: { area, files: [...entries, info] },
                  file: info,
                });
              })
            }
          >
            <p>
              {area.name} · Limit {config.maxUploadBytes.toLocaleString()} bytes
            </p>
            <label>
              File
              <input name="file" type="file" required />
            </label>
            <label>
              Description
              <input name="description" maxLength={500} />
            </label>
          </Fields>
        );
      if (screen.title === "File details") {
        const { file } = screen;
        return (
          <>
            <h2>{file.filename}</h2>
            <p className="plain">{file.description}</p>
            <p>
              Size : {file.size.toLocaleString()} bytes
              <br />
              Uploaded : {date(file.date)} by {file.uploader}
              <br />
              Checksum : {file.checksum}
            </p>
            <nav>
              <a
                aria-keyshortcuts="D"
                href={`/api/${filesPath(area)}/${file.id}`}
                download={file.filename}
              >
                <kbd aria-hidden="true">[D]</kbd>Download
              </a>
              <Key k="Q" action={() => files(area)}>
                Back
              </Key>
            </nav>
          </>
        );
      }
      return (
        <>
          <h2>{area.name}</h2>
          {entries.length ? (
            <>
              <div className="columns">
                <span>Filename</span>
                <span>Bytes</span>
                <span>Date</span>
                <span>Description</span>
              </div>
              {entries.map((file, i) => (
                <div className="columns entry" key={file.id}>
                  <Key
                    k={digit(i)}
                    action={() =>
                      go({ title: "File details", file, directory })
                    }
                  >
                    {file.filename}
                  </Key>
                  <span>{file.size}</span>
                  <span>{date(file.date).split(",")[0]}</span>
                  <span>{file.description}</span>
                </div>
              ))}
              <p>
                {entries.length} files,{" "}
                {entries.reduce((n, f) => n + f.size, 0).toLocaleString()} bytes
                total · Select a file for details and download.
              </p>
            </>
          ) : (
            <p>No files yet.</p>
          )}
          <nav>
            <Key k="U" action={() => go({ title: "Upload file", directory })}>
              Upload
            </Key>
            <Key k="Q" action={areas}>
              Quit
            </Key>
          </nav>
        </>
      );
    }
  }
}
