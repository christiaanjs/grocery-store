// Resolves the names an ingredient goes by. A name with no aliases is its own ingredient.

export function nameKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

export class IngredientNames {
  private readonly main = new Map<string, string>(); // alias key -> main name

  constructor(aliases: { alias: string; name: string }[] = []) {
    for (const row of aliases) this.main.set(nameKey(row.alias), row.name);
  }

  /** The key every name of this ingredient shares. */
  key(name: string): string {
    return nameKey(this.main.get(nameKey(name)) ?? name);
  }

  /** The main name if `name` belongs to a merged ingredient, otherwise `name` itself. */
  display(name: string): string {
    const key = this.key(name);
    for (const main of this.main.values()) if (nameKey(main) === key) return main;
    return name;
  }

  aliases(name: string): string[] {
    const key = this.key(name);
    return [...this.main].filter(([, main]) => nameKey(main) === key).map(([alias]) => alias);
  }

  /** Every key the ingredient goes by, main name first. */
  keys(name: string): string[] {
    return [this.key(name), ...this.aliases(name)];
  }

  /** The record stored under the main name, else under the first alias that has one. */
  pick<T>(name: string, records: T[], recordName: (record: T) => string): T | undefined {
    for (const key of this.keys(name)) {
      const found = records.find((r) => nameKey(recordName(r)) === key);
      if (found) return found;
    }
    return undefined;
  }
}
