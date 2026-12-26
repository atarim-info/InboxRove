import type {
  AnyBulkWriteOperation,
  BulkWriteOptions,
  BulkWriteResult,
  Collection,
  CountDocumentsOptions,
  DeleteOptions,
  DeleteResult,
  Db,
  Filter,
  FindCursor,
  FindOneAndUpdateOptions,
  FindOptions,
  InsertOneOptions,
  InsertOneResult,
  OptionalUnlessRequiredId,
  UpdateFilter,
  UpdateOptions,
  UpdateResult,
  WithId,
} from "mongodb";

export interface OwnedDoc {
  readonly owner_id: string;
}

export interface OwnedUpdate<T extends OwnedDoc> {
  readonly filter: Filter<T>;
  readonly update: UpdateFilter<T>;
  readonly upsert?: boolean;
}

export interface OwnerCollection<T extends OwnedDoc> {
  find(filter: Filter<T>, options?: FindOptions): FindCursor<WithId<T>>;
  findOne(filter: Filter<T>, options?: FindOptions): Promise<WithId<T> | null>;
  updateOne(
    filter: Filter<T>,
    update: UpdateFilter<T>,
    options?: UpdateOptions,
  ): Promise<UpdateResult<T>>;
  findOneAndUpdate(
    filter: Filter<T>,
    update: UpdateFilter<T>,
    options: FindOneAndUpdateOptions,
  ): Promise<WithId<T> | null>;
  /** Runs all updates in one request. An empty list is permitted. */
  updateEach(
    updates: readonly OwnedUpdate<T>[],
    options?: BulkWriteOptions,
  ): Promise<BulkWriteResult | null>;
  insertOne(doc: Omit<T, "owner_id">, options?: InsertOneOptions): Promise<InsertOneResult<T>>;
  /** An empty list is permitted. */
  insertMany(docs: readonly Omit<T, "owner_id">[], options?: BulkWriteOptions): Promise<void>;
  countDocuments(filter: Filter<T>, options?: CountDocumentsOptions): Promise<number>;
  deleteMany(filter: Filter<T>, options?: DeleteOptions): Promise<DeleteResult>;
}

/**
 * Opens a collection for one owner. Each query gets the owner filter here, and each new
 * document gets the owner.
 * The filter of the caller can only make the result smaller.
 */
export function ownerCollection<T extends OwnedDoc = OwnedDoc & Record<string, unknown>>(
  db: Db,
  name: string,
  ownerId: string,
): OwnerCollection<T> {
  // The driver changes a 64-bit number to a normal number, and the schema refuses that number
  // when it is written again. This option keeps it as a Long.
  const collection: Collection<T> = db.collection<T>(name, { promoteLongs: false });
  const owned = (filter: Filter<T>) => ({ $and: [{ owner_id: ownerId }, filter] }) as Filter<T>;
  const withOwner = (doc: Omit<T, "owner_id">) =>
    ({ ...doc, owner_id: ownerId }) as unknown as OptionalUnlessRequiredId<T>;
  return {
    find: (filter, options) => collection.find(owned(filter), options),
    findOne: (filter, options) => collection.findOne(owned(filter), options),
    updateOne: (filter, update, options) => collection.updateOne(owned(filter), update, options),
    findOneAndUpdate: (filter, update, options) =>
      collection.findOneAndUpdate(owned(filter), update, options),
    updateEach: async (updates, options) => {
      if (updates.length === 0) return null;
      const operations = updates.map(({ filter, update, upsert = false }) => ({
        updateOne: { filter: owned(filter), update, upsert },
      }));
      return collection.bulkWrite(operations as AnyBulkWriteOperation<T>[], options);
    },
    insertOne: (doc, options) => collection.insertOne(withOwner(doc), options),
    insertMany: async (docs, options) => {
      if (docs.length > 0) await collection.insertMany(docs.map(withOwner), options);
    },
    countDocuments: (filter, options) => collection.countDocuments(owned(filter), options),
    deleteMany: (filter, options) => collection.deleteMany(owned(filter), options),
  };
}
