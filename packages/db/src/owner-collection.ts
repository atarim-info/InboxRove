import type {
  Collection,
  Db,
  Filter,
  FindCursor,
  FindOptions,
  UpdateFilter,
  UpdateOptions,
  UpdateResult,
  WithId,
} from "mongodb";

export interface OwnedDoc {
  readonly owner_id: string;
}

export interface OwnerCollection<T extends OwnedDoc> {
  find(filter: Filter<T>, options?: FindOptions): FindCursor<WithId<T>>;
  findOne(filter: Filter<T>, options?: FindOptions): Promise<WithId<T> | null>;
  updateOne(
    filter: Filter<T>,
    update: UpdateFilter<T>,
    options?: UpdateOptions,
  ): Promise<UpdateResult<T>>;
}

/**
 * Opens a collection for one owner. Each query gets the owner filter here.
 * The filter of the caller can only make the result smaller.
 */
export function ownerCollection<T extends OwnedDoc = OwnedDoc & Record<string, unknown>>(
  db: Db,
  name: string,
  ownerId: string,
): OwnerCollection<T> {
  const collection: Collection<T> = db.collection<T>(name);
  const owned = (filter: Filter<T>) => ({ $and: [{ owner_id: ownerId }, filter] }) as Filter<T>;
  return {
    find: (filter, options) => collection.find(owned(filter), options),
    findOne: (filter, options) => collection.findOne(owned(filter), options),
    updateOne: (filter, update, options) => collection.updateOne(owned(filter), update, options),
  };
}
