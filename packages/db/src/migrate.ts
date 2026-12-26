import { MongoClient, type Db } from "mongodb";
import { COLLECTION_SPECS, COLLECTIONS, CURRENT_SCHEMA_VERSION } from "./schema.js";

interface SchemaMetaDoc {
  _id: string;
  version: number;
  updated_at: Date;
}

export async function readSchemaVersion(db: Db): Promise<number | null> {
  const meta = db.collection<SchemaMetaDoc>(COLLECTIONS.systemMeta);
  const doc = await meta.findOne({ _id: "schema_version" });
  return doc ? doc.version : null;
}

export async function migrateDatabase(
  db: Db,
): Promise<{ readonly version: number; readonly applied: boolean }> {
  const existingCollections = new Set((await db.listCollections().toArray()).map((c) => c.name));

  for (const spec of COLLECTION_SPECS) {
    if (!existingCollections.has(spec.name)) {
      await db.createCollection(spec.name, { validator: spec.validator });
    } else {
      await db.command({ collMod: spec.name, validator: spec.validator });
    }

    const collection = db.collection(spec.name);
    for (const { name } of await collection.listIndexes().toArray()) {
      if (spec.oldIndexes?.includes(name as string)) await collection.dropIndex(name as string);
    }
    if (spec.indexes.length > 0) {
      await collection.createIndexes([...spec.indexes]);
    }
  }

  const currentVersion = await readSchemaVersion(db);
  if (currentVersion === CURRENT_SCHEMA_VERSION) {
    return { version: CURRENT_SCHEMA_VERSION, applied: false };
  }

  const meta = db.collection<SchemaMetaDoc>(COLLECTIONS.systemMeta);
  await meta.updateOne(
    { _id: "schema_version" },
    {
      $set: {
        version: CURRENT_SCHEMA_VERSION,
        updated_at: new Date(),
      },
    },
    { upsert: true },
  );

  return { version: CURRENT_SCHEMA_VERSION, applied: true };
}

export async function connectAndMigrate(
  mongoUri: string,
  dbName: string,
): Promise<{ readonly version: number; readonly applied: boolean }> {
  const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 5_000 });
  try {
    await client.connect();
    return await migrateDatabase(client.db(dbName));
  } finally {
    await client.close();
  }
}
