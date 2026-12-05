import * as fs from "node:fs";
import * as path from "node:path";
import Database from "better-sqlite3";
import { load } from "ts-dotenv";
import { TraderState } from "./lib/state.js";

const SQLITE_HEADER = Buffer.from("SQLite format 3\0");
const config = load({
  STATE_DB_FILE: {
    type: String,
    default: "trader_state.sqlite",
  },
  STATE_FILE: {
    type: String,
    default: "trader_state.json",
  },
});

const [operation, filePath] = process.argv.slice(2);
if (operation !== "export" && operation !== "import") {
  throw new Error(
    "Usage: npm run state:export -- [output.json] | npm run state:import -- <input.json|input.sqlite>",
  );
}
if (operation === "import" && !filePath) {
  throw new Error("An input JSON or SQLite database file is required.");
}

const state = new TraderState(config.STATE_DB_FILE, config.STATE_FILE);
try {
  if (operation === "export") {
    const json = `${state.exportJson()}\n`;
    if (!filePath || filePath === "-") {
      process.stdout.write(json);
    } else {
      if (path.resolve(filePath) === path.resolve(config.STATE_DB_FILE)) {
        throw new Error("The export file must not overwrite the state database.");
      }
      fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
      fs.writeFileSync(filePath, json, "utf8");
    }
  } else {
    const resolvedInput = path.resolve(filePath!);
    if (resolvedInput === path.resolve(config.STATE_DB_FILE)) {
      throw new Error("The import file must not be the active state database.");
    }
    const input = fs.readFileSync(resolvedInput);
    let json: string;
    if (input.subarray(0, SQLITE_HEADER.length).equals(SQLITE_HEADER)) {
      const source = new Database(resolvedInput, {
        readonly: true,
        fileMustExist: true,
      });
      try {
        const hasLegacyDocument = Boolean(
          source
            .prepare(
              "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'state_documents'",
            )
            .get(),
        );
        if (hasLegacyDocument) {
          const document = source
            .prepare("SELECT payload FROM state_documents WHERE id = 1")
            .get() as { payload: string } | undefined;
          if (!document) {
            throw new Error(`No TraderJS state found in ${resolvedInput}`);
          }
          json = document.payload;
        } else if (
          source
            .prepare("SELECT 1 FROM state_values WHERE key = 'initialized'")
            .get()
        ) {
          json = TraderState.readDatabaseJson(source);
        } else {
          throw new Error(`No TraderJS state found in ${resolvedInput}`);
        }
      } finally {
        source.close();
      }
    } else {
      json = input.toString("utf8");
    }

    state.importJson(json);
  }
} finally {
  state.close();
}
