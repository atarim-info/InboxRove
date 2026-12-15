import process from "node:process";
import { connectAndMigrate } from "../packages/db/dist/index.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const dbName = process.env.MONGO_DB_NAME ?? "inboxrove";

const result = await connectAndMigrate(mongoUri, dbName);
process.stdout.write(
  `Database ${dbName} migrated: version=${result.version}, applied=${result.applied}\n`,
);
