import 'reflect-metadata';

/**
 * R01 — the 10 service categories shipped with the platform
 * (docs/02 A2.1: Plumbing, Electrical, Maid/Cleaning, AC Repair, Refrigerator
 * Repair, Washing Machine Repair, Carpentry, Painting, Pest Control, Other).
 * Commission % is the snapshot default per service (configurable by admin
 * later); pricing itself comes from the pro's quote.
 */
export interface CatalogSeedItem {
  name: string;
  slug: string;
  description: string;
  commissionPct: number;
}

export const CATALOG_SEED: CatalogSeedItem[] = [
  {
    name: 'Plumbing',
    slug: 'plumbing',
    description:
      'Leaking taps, burst pipes, blockage removal, geyser repair & installation.',
    commissionPct: 10,
  },
  {
    name: 'Electrical',
    slug: 'electrical',
    description:
      'Power failures, switchboard/circuit repair, fan & light fitting, wiring.',
    commissionPct: 10,
  },
  {
    name: 'Maid / Cleaning',
    slug: 'maid-cleaning',
    description:
      'Deep cleaning, kitchen/bathroom scrubbing, full-home or per-room tasks.',
    commissionPct: 10,
  },
  {
    name: 'AC Repair',
    slug: 'ac-repair',
    description:
      'Gas refill, cooling issues, installation & servicing for split/window ACs.',
    commissionPct: 10,
  },
  {
    name: 'Refrigerator Repair',
    slug: 'refrigerator-repair',
    description:
      'Not cooling, gas leak, compressor check, defrost & door seal fixes.',
    commissionPct: 10,
  },
  {
    name: 'Washing Machine Repair',
    slug: 'washing-machine-repair',
    description:
      'Drum/leak issues, water flow problems, service & installation.',
    commissionPct: 10,
  },
  {
    name: 'Carpentry',
    slug: 'carpentry',
    description:
      'Door & window repair, furniture assembly/fix, kitchen cabinet work.',
    commissionPct: 10,
  },
  {
    name: 'Painting',
    slug: 'painting',
    description:
      'Wall textures, touch-ups and full-room painting (labour, per room).',
    commissionPct: 10,
  },
  {
    name: 'Pest Control',
    slug: 'pest-control',
    description: 'Cockroach, mosquito, termite and rodent treatment for homes.',
    commissionPct: 10,
  },
  {
    name: 'Other',
    slug: 'other',
    description:
      'Anything else — describe the task and nearby workers will see it.',
    commissionPct: 10,
  },
];
