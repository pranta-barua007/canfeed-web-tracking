import { drizzle } from "drizzle-orm/postgres-js";
import postgres, { type Sql } from "postgres";
import * as schema from "./schema";
import { DB_URL } from "./config";

const globalForDb = globalThis as unknown as {
    conn: Sql | undefined;
};

const client = globalForDb.conn ?? postgres(DB_URL!, { prepare: false });

if (process.env.NODE_ENV !== "production") {
    globalForDb.conn = client;
}

export const db = drizzle({ client, schema });
