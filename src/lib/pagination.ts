// Prisma offsets must fit its signed 32-bit pagination input.
export function parsePagination(params: URLSearchParams) {
  function integer(key: string, fallback: number) {
    const value = params.get(key) ?? "";
    const n = Number(value);
    return /^\d+$/.test(value) && Number.isSafeInteger(n) ? Math.max(1, n) : fallback;
  }
  const pageSize = Math.min(integer("pageSize", 20), 100);
  const page = Math.min(integer("page", 1), Math.floor(2147483647 / pageSize) + 1);
  return { page, pageSize, skip: (page - 1) * pageSize };
}
