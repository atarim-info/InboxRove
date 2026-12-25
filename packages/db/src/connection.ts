import { MongoClient, type Db } from "mongodb";

export type { Db } from "mongodb";

export interface DatabaseConnection {
  readonly client: MongoClient;
  readonly db: Db;
  close(): Promise<void>;
}

export async function connectDatabase(
  mongoUri: string,
  dbName: string,
): Promise<DatabaseConnection> {
  const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 5_000 });
  try {
    await client.connect();
  } catch (err) {
    await client.close();
    throw err;
  }
  return { client, db: client.db(dbName), close: () => client.close() };
}
