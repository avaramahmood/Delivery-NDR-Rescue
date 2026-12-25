// G2: per-brand configuration (tone, allowed actions, languages, ops contact), from config/brands.json.
// Customer-specific glue: this file's *data* belongs to Dellivery's brands; the registry is reusable core.
import { readFileSync } from 'node:fs';
import { BrandConfigSchema, BrandsFileSchema, type BrandConfig } from './schemas.ts';

export class BrandRegistry {
  private readonly defaults: BrandConfig;
  private readonly overrides: Record<string, Partial<BrandConfig>>;

  private constructor(defaults: BrandConfig, overrides: Record<string, Partial<BrandConfig>>) {
    this.defaults = defaults;
    this.overrides = overrides;
  }

  static fromObject(raw: unknown): BrandRegistry {
    const parsed = BrandsFileSchema.parse(raw);
    return new BrandRegistry(parsed.default, parsed.brands);
  }

  static load(path = new URL('../config/brands.json', import.meta.url)): BrandRegistry {
    return BrandRegistry.fromObject(JSON.parse(readFileSync(path, 'utf8')));
  }

  get(brand: string): BrandConfig {
    return BrandConfigSchema.parse({ ...this.defaults, ...(this.overrides[brand] ?? {}) });
  }

  all(): Record<string, BrandConfig> {
    return Object.fromEntries(Object.keys(this.overrides).map((b) => [b, this.get(b)]));
  }
}
