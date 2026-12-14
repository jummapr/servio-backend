import type { CatalogService } from '../catalog/catalog.service';
import type { PublicWorkersService } from '../workers/public-workers.service';
import { SearchService } from './search.service';

describe('SearchService', () => {
  let catalog: { searchActive: jest.Mock };
  let workers: { search: jest.Mock };
  let service: SearchService;

  beforeEach(() => {
    catalog = { searchActive: jest.fn() };
    workers = { search: jest.fn() };
    service = new SearchService(
      catalog as unknown as CatalogService,
      workers as unknown as PublicWorkersService,
    );
  });

  it('returns the top services and five ranked workers', async () => {
    catalog.searchActive.mockResolvedValue([
      { id: 's1', name: 'Plumbing' },
      { id: 's2', name: 'Cleaning' },
      { id: 's3', name: 'Electrical' },
      { id: 's4', name: 'Carpentry' },
    ]);
    workers.search.mockResolvedValue({
      data: [{ id: 'w1', fullName: 'Ramesh Solanki' }],
      total: 12,
    });

    const result = await service.suggestions('  Plumber ', {
      lat: 23.02,
      lng: 72.57,
    });

    expect(catalog.searchActive).toHaveBeenCalledWith('Plumber', 20);
    expect(workers.search).toHaveBeenCalledWith({
      query: 'Plumber',
      serviceIds: ['s1', 's2', 's3', 's4'],
      page: 1,
      limit: 5,
      lat: 23.02,
      lng: 72.57,
      radiusKm: undefined,
    });
    expect(result.services).toHaveLength(3);
    expect(result.workerCount).toBe(12);
    expect(result.near).toBe(true);
    expect(result.radiusKm).toBe(25);
  });

  it('paginates results and exposes the best matching service', async () => {
    catalog.searchActive.mockResolvedValue([
      { id: 's1', name: 'Plumbing' },
      { id: 's2', name: 'Bathroom fittings' },
    ]);
    workers.search.mockResolvedValue({
      data: [{ id: 'w1', fullName: 'Ramesh Solanki' }],
      total: 21,
    });

    const result = await service.results('plumber', { page: 2, limit: 8 });

    expect(result.service).toEqual({ id: 's1', name: 'Plumbing' });
    expect(result.services).toHaveLength(2);
    expect(result.pagination).toEqual({
      page: 2,
      limit: 8,
      total: 21,
      totalPages: 3,
      hasNext: true,
    });
    expect(workers.search).toHaveBeenCalledWith(
      expect.objectContaining({
        query: 'plumber',
        page: 2,
        limit: 8,
        serviceIds: ['s1', 's2'],
      }),
    );
  });

  it('returns an empty page when nothing matches', async () => {
    catalog.searchActive.mockResolvedValue([]);
    workers.search.mockResolvedValue({ data: [], total: 0 });

    const result = await service.results('pipe welding', { page: 1, limit: 8 });

    expect(result.service).toBeNull();
    expect(result.pagination.totalPages).toBe(0);
    expect(result.pagination.hasNext).toBe(false);
  });
});
