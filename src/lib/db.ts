import Database from "better-sqlite3";
import fs from "fs";
import path from "path";
import { randomUUID } from "crypto";
import {
  RESERVATION_STATUSES,
  ACTIVE_STATUSES,
  isActiveStatus,
  type ActiveStatus,
  type CountedReservationPage,
  type Reservation,
  type ReservationCounts,
  type ReservationFilter,
  type ReservationInput,
  type ReservationPage,
  type ReservationStatus,
} from "./types";
import { requireEnv } from "./env-app";
import { canonicalEmail } from "./guest";
import { PAGE_SIZE } from "./pagination";
import { USER_BUSY_MESSAGE } from "./reservation-rules";
import { formatDateLong } from "./datetime";
import { foldForSearch } from "./search";

const COLS =
  "id,createdAt,updatedAt,status,fullName,email,boothId,startsAt,endsAt,note,seriesId,ref";

// Interpolated, so only ever fed the fixed status lists, never input.
const inList = (xs: readonly string[]) => xs.map((x) => `'${x}'`).join(", ");
const TABLE_BODY = `(
  id TEXT PRIMARY KEY,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN (${inList(RESERVATION_STATUSES)})),
  fullName TEXT, email TEXT,
  boothId TEXT NOT NULL,
  startsAt TEXT NOT NULL,
  endsAt TEXT NOT NULL,
  note TEXT,
  seriesId TEXT,
  ref TEXT
)`;

type Row = Record<string, string | number | null>;
type BookedRange = { startsAt: string; endsAt: string };

const startOfDay = (date: string): string => `${date}T00:00`;
const endOfDay = (date: string): string => `${date}T23:59`;
const toRange = (r: Row): BookedRange => ({
  startsAt: String(r.startsAt),
  endsAt: String(r.endsAt),
});
const heldBy =
  (mailbox: string) =>
  (r: Row): boolean =>
    canonicalEmail(String(r.email ?? "")) === mailbox;

const ACTIVE_LIST = inList(ACTIVE_STATUSES);

export class SlotUnavailableError extends Error {
  constructor(message = "That time slot is no longer available.") {
    super(message);
    this.name = "SlotUnavailableError";
  }
}

export class UserBusyError extends Error {
  constructor(message = USER_BUSY_MESSAGE) {
    super(message);
    this.name = "UserBusyError";
  }
}

// A nullable column can be added in place; anything else still means a wipe.
function ensureColumn(db: Database.Database, name: string, decl: string) {
  const cols = db.pragma("table_info(reservations)") as { name: string }[];
  if (cols.some((c) => c.name === name)) return;
  db.exec(`ALTER TABLE reservations ADD COLUMN ${name} ${decl};`);
}

// No migrations: a column change means wiping the DB file.
function initSchema(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS reservations ${TABLE_BODY};`);
  ensureColumn(db, "seriesId", "TEXT");
  ensureColumn(db, "ref", "TEXT");
  // Serves every lookup by day, which the public board runs on each visit.
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_reservations_order ON reservations(startsAt, createdAt);`,
  );
  // Serves the dashboard's ORDER BY, so LIMIT stops early without a sort.
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_reservations_newest ON reservations(createdAt, startsAt);`,
  );
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_reservations_slot ON reservations(boothId, startsAt, status);`,
  );
  // Serves "cancel all remaining dates", which walks one series at a time.
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_reservations_series ON reservations(seriesId, startsAt);`,
  );
  // Serves a partner's lookups, which name a reservation by its own booking.
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_reservations_ref ON reservations(ref);`,
  );
}

// Lazy singleton with its statement cache, so neither outlives the other.
let _db: Database.Database | null = null;
let _stmts: Map<string, Database.Statement> | null = null;
function getDb(): Database.Database {
  if (_db) return _db;
  const dbFile = requireEnv("DATA_FILE");
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const db = new Database(dbFile);
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
  // SQLite folds only A-Z, so search folds through JS, where Ç and Ë fold too.
  db.function("fold", { deterministic: true }, (v: unknown) =>
    foldForSearch(v == null ? "" : String(v)),
  );
  // One mailbox, one owner, so a member sees what they booked under any spelling of it.
  db.function("canon", { deterministic: true }, (v: unknown) =>
    canonicalEmail(v == null ? "" : String(v)),
  );
  initSchema(db);
  _db = db;
  _stmts = new Map();
  return db;
}

// Compiled once per connection; static SQL only, or the cache fills up.
function prep(sql: string): Database.Statement {
  const db = getDb();
  let stmt = _stmts!.get(sql);
  if (!stmt) {
    stmt = db.prepare(sql);
    _stmts!.set(sql, stmt);
  }
  return stmt;
}

function insert(r: Reservation) {
  prep(
    `INSERT INTO reservations (${COLS}) VALUES (@id,@createdAt,@updatedAt,@status,@fullName,@email,@boothId,@startsAt,@endsAt,@note,@seriesId,@ref)`,
  ).run(toRow(r));
}

function toRow(r: Reservation): Row {
  return {
    id: r.id,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    status: r.status,
    fullName: r.fullName ?? null,
    email: r.email ?? null,
    boothId: r.boothId ?? "",
    startsAt: r.startsAt ?? "",
    endsAt: r.endsAt ?? "",
    note: r.note ?? null,
    seriesId: r.seriesId ?? null,
    ref: r.ref ?? null,
  };
}

function fromRow(r: Row): Reservation {
  const s = (v: string | number | null) => (v == null ? undefined : String(v));
  return {
    id: String(r.id),
    createdAt: String(r.createdAt),
    updatedAt: String(r.updatedAt ?? r.createdAt),
    status: String(r.status) as ReservationStatus,
    fullName: s(r.fullName),
    email: s(r.email),
    boothId: s(r.boothId),
    startsAt: s(r.startsAt),
    endsAt: s(r.endsAt),
    note: s(r.note),
    seriesId: s(r.seriesId),
    ref: s(r.ref),
  };
}

export interface ReservationQuery {
  filter?: ReservationFilter;
  search?: string;
  page?: number;
  pageSize?: number;
  /** Stat-box tallies; they move only on a write, so paging skips the scan. */
  withCounts?: boolean;
}

const SEARCH_COLS = ["fullName", "email", "boothId", "note"];

function reservationCounts(): ReservationCounts {
  const r = prep(
    `SELECT
         SUM(CASE WHEN status != 'deleted' THEN 1 ELSE 0 END) AS total,
         SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
         SUM(CASE WHEN status = 'confirmed' THEN 1 ELSE 0 END) AS confirmed,
         SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
         SUM(CASE WHEN status = 'deleted' THEN 1 ELSE 0 END) AS deleted
       FROM reservations`,
  ).get() as Record<string, number | null>;
  return {
    total: Number(r.total ?? 0),
    pending: Number(r.pending ?? 0),
    confirmed: Number(r.confirmed ?? 0),
    cancelled: Number(r.cancelled ?? 0),
    deleted: Number(r.deleted ?? 0),
  };
}

/** Omitting `withCounts` types the tallies as present, hence the overload. */
export function queryReservations(
  q?: Omit<ReservationQuery, "withCounts">,
): CountedReservationPage;
export function queryReservations(q: ReservationQuery): ReservationPage;

export function queryReservations(q: ReservationQuery = {}): ReservationPage {
  const page = Math.max(1, Math.trunc(q.page ?? 1));
  const pageSize = Math.min(
    100,
    Math.max(1, Math.trunc(q.pageSize ?? PAGE_SIZE)),
  );

  const where: string[] = [];
  const params: (string | number)[] = [];

  if (!q.filter || q.filter === "all") {
    where.push("status != 'deleted'");
  } else {
    where.push("status = ?");
    params.push(q.filter);
  }

  const search = foldForSearch((q.search ?? "").trim());
  if (search) {
    // instr, not LIKE, so a typed % or _ is a character and not a wildcard.
    where.push(
      "(" +
        SEARCH_COLS.map((c) => `instr(fold(${c}), ?) > 0`).join(" OR ") +
        ")",
    );
    SEARCH_COLS.forEach(() => params.push(search));
  }

  // Never empty: the status clause above is pushed on every path.
  const whereSql = `WHERE ${where.join(" AND ")}`;

  // Only four shapes of WHERE exist, so both statements stay cacheable.
  const total = (
    prep(`SELECT COUNT(*) AS n FROM reservations ${whereSql}`).get(
      ...params,
    ) as { n: number }
  ).n;

  // Newest request on top: "latest" means asked for last, not booked for latest.
  const rows = prep(
    `SELECT * FROM reservations ${whereSql} ORDER BY createdAt DESC, startsAt DESC LIMIT ? OFFSET ?`,
  ).all(...params, pageSize, (page - 1) * pageSize) as Row[];

  return {
    reservations: rows.map(fromRow),
    total,
    page,
    pageSize,
    // Five whole-table aggregates, too costly for a keystroke or a page click.
    counts: q.withCounts === false ? undefined : reservationCounts(),
  };
}

/** The date is a prefix of startsAt, so the index serves the day range. */
export function reservedRanges(boothId: string, date: string): BookedRange[] {
  // Times only: this feeds the public board, so no name ever leaves the row.
  const rows = prep(
    `SELECT startsAt, endsAt
       FROM reservations
       WHERE boothId = ? AND startsAt BETWEEN ? AND ? AND status IN (${ACTIVE_LIST})
       ORDER BY startsAt`,
  ).all(boothId, startOfDay(date), endOfDay(date)) as Row[];
  return rows.map(toRange);
}

/** A booth with no active reservation that day is absent from the map. */
export function reservationCountsByBooth(date: string): Map<string, number> {
  const rows = prep(
    `SELECT boothId, COUNT(*) AS n
       FROM reservations
       WHERE startsAt BETWEEN ? AND ? AND status IN (${ACTIVE_LIST})
       GROUP BY boothId`,
  ).all(startOfDay(date), endOfDay(date)) as Row[];
  return new Map(rows.map((r) => [String(r.boothId), Number(r.n)]));
}

/** What this email holds that day, across booths, since a run can span them. */
export function heldRangesForEmail(email: string, date: string): BookedRange[] {
  // A day's rows are few, and SQL cannot strip Gmail's dots.
  const rows = prep(
    `SELECT email, startsAt, endsAt
       FROM reservations
       WHERE startsAt BETWEEN ? AND ? AND status IN (${ACTIVE_LIST})
       ORDER BY startsAt`,
  ).all(startOfDay(date), endOfDay(date)) as Row[];
  return rows.filter(heldBy(canonicalEmail(email))).map(toRange);
}

// Half-open, so edges do not clash; the day bound skips older history.
function isTaken(
  boothId: string,
  startsAt: string,
  endsAt: string,
  exceptId: string,
): boolean {
  const clash = prep(
    `SELECT 1 FROM reservations
       WHERE boothId = ? AND status IN (${ACTIVE_LIST}) AND id != ?
         AND startsAt >= ? AND startsAt < ? AND endsAt > ?
       LIMIT 1`,
  ).get(boothId, exceptId, startOfDay(startsAt.slice(0, 10)), endsAt, startsAt);
  return !!clash;
}

// Must run inside a transaction; `exceptId` lets an edited booking not clash with itself.
function assertFree(
  r: Pick<Reservation, "boothId" | "startsAt" | "endsAt" | "email">,
  exceptId: string,
): void {
  const dayStart = startOfDay(r.startsAt!.slice(0, 10));
  if (isTaken(r.boothId!, r.startsAt!, r.endsAt!, exceptId))
    throw new SlotUnavailableError();
  // One person cannot hold two booths at once, keyed on their mailbox.
  if (r.email) {
    const want = canonicalEmail(r.email);
    const overlapping = prep(
      `SELECT email FROM reservations
         WHERE status IN (${ACTIVE_LIST}) AND id != ?
           AND startsAt >= ? AND startsAt < ? AND endsAt > ?`,
    ).all(exceptId, dayStart, r.endsAt, r.startsAt) as Row[];
    const selfClash = overlapping.some(heldBy(want));
    if (selfClash) throw new UserBusyError();
  }
}

function insertIfFree(r: Reservation): void {
  assertFree(r, r.id);
  insert(r);
}

// The same class again, so the route's instanceof checks still hold.
function namingDate(err: Error, startsAt: string): Error {
  const message = `${formatDateLong(startsAt.slice(0, 10))}: ${err.message}`;
  return err instanceof SlotUnavailableError
    ? new SlotUnavailableError(message)
    : new UserBusyError(message);
}

/** All dates or none: a clash on any one rolls the whole series back. */
export function createReservationSeries(
  entries: readonly { input: ReservationInput; status: ActiveStatus }[],
): Reservation[] {
  const db = getDb();
  const now = new Date().toISOString();
  const seriesId = entries.length > 1 ? randomUUID() : undefined;
  const reservations: Reservation[] = entries.map(({ input, status }) => ({
    ...input,
    id: randomUUID(),
    createdAt: now,
    updatedAt: now,
    status,
    seriesId,
  }));

  const tx = db.transaction((rows: Reservation[]) => {
    for (const r of rows) {
      try {
        insertIfFree(r);
      } catch (err) {
        const refusal =
          err instanceof SlotUnavailableError || err instanceof UserBusyError;
        // A single booking names no date: the person is looking at it.
        if (refusal && seriesId) throw namingDate(err, r.startsAt!);
        throw err;
      }
    }
  });

  tx(reservations);
  return reservations;
}

export interface PartnerReservation {
  reservation: Reservation;
  /** False when this booking already held one, which is handed back untouched. */
  created: boolean;
}

/** Confirms the free booth with the fewest bookings that day, the earlier listed on a tie; one per `ref`. */
export function reserveFirstFree(
  boothIds: readonly string[],
  input: ReservationInput & { ref: string; startsAt: string; endsAt: string },
): PartnerReservation {
  const tx = getDb().transaction((): PartnerReservation => {
    const held = prep(
      `SELECT * FROM reservations WHERE ref = ? AND status IN (${ACTIVE_LIST}) ORDER BY createdAt LIMIT 1`,
    ).get(input.ref) as Row | undefined;
    if (held) return { reservation: fromRow(held), created: false };

    const counts = reservationCountsByBooth(input.startsAt.slice(0, 10));
    const busy = (id: string): number => counts.get(id) ?? 0;
    // A stable sort, so booths with equal counts keep the order they were listed in.
    const quietestFirst = [...boothIds].sort((a, b) => busy(a) - busy(b));
    const boothId = quietestFirst.find(
      (id) => !isTaken(id, input.startsAt, input.endsAt, ""),
    );
    if (!boothId) throw new SlotUnavailableError();

    const now = new Date().toISOString();
    const reservation: Reservation = {
      ...input,
      boothId,
      id: randomUUID(),
      createdAt: now,
      updatedAt: now,
      status: "confirmed",
    };
    insert(reservation);
    return { reservation, created: true };
  });
  return tx();
}

/** Cancels whatever a partner's booking still holds; empty when it holds nothing. */
export function cancelByRef(ref: string): Reservation[] {
  const rows = prep(
    `UPDATE reservations SET status = 'cancelled', updatedAt = ?
       WHERE ref = ? AND status IN (${ACTIVE_LIST})
       RETURNING *`,
  ).all(new Date().toISOString(), ref) as Row[];
  return rows.map(fromRow);
}

/** Every date of one series, first to last, whatever its status. */
export function seriesReservations(seriesId: string): Reservation[] {
  const rows = prep(
    "SELECT * FROM reservations WHERE seriesId = ? ORDER BY startsAt",
  ).all(seriesId) as Row[];
  return rows.map(fromRow);
}

/** Cancels the dates still ahead; a date already started is left as it is. */
export function cancelSeriesFrom(
  seriesId: string,
  fromDateTime: string,
): Reservation[] {
  const rows = prep(
    `UPDATE reservations SET status = 'cancelled', updatedAt = ?
       WHERE seriesId = ? AND status IN (${ACTIVE_LIST}) AND startsAt >= ?
       RETURNING *`,
  ).all(new Date().toISOString(), seriesId, fromDateTime) as Row[];
  return rows
    .map(fromRow)
    .sort((a, b) => a.startsAt!.localeCompare(b.startsAt!));
}

/** Hard delete, only for a booking whose confirmation email failed. */
export function discardReservation(id: string): boolean {
  const res = prep("DELETE FROM reservations WHERE id = ?").run(id);
  return res.changes > 0;
}

export function deleteReservations(ids: string[]): number {
  if (ids.length === 0) return 0;
  // One JSON parameter, so any number of ids fits one cached statement.
  const res = prep(
    `DELETE FROM reservations WHERE status = 'deleted' AND id IN (SELECT value FROM json_each(?))`,
  ).run(JSON.stringify(ids));
  return res.changes;
}

export function getReservation(id: string): Reservation | null {
  const row = prep("SELECT * FROM reservations WHERE id = ?").get(id) as
    Row | undefined;
  return row ? fromRow(row) : null;
}

export function updateReservationStatus(
  id: string,
  status: ReservationStatus,
): Reservation | null {
  const row = prep(
    "UPDATE reservations SET status = ?, updatedAt = ? WHERE id = ? RETURNING *",
  ).get(status, new Date().toISOString(), id) as Row | undefined;
  return row ? fromRow(row) : null;
}

/** One page of what this mailbox booked: everything not yet over by start, then the past newest first. */
export function reservationsForEmail(
  email: string,
  now: string,
  page: number,
  pageSize: number,
): { reservations: Reservation[]; total: number } {
  const want = canonicalEmail(email);
  const total = (
    prep(
      `SELECT COUNT(*) AS n FROM reservations WHERE canon(email) = ? AND status != 'deleted'`,
    ).get(want) as { n: number }
  ).n;
  // The CASE is null for every past row, so they fall through to newest first.
  const rows = prep(
    `SELECT * FROM reservations
       WHERE canon(email) = ? AND status != 'deleted'
       ORDER BY (endsAt <= ?) ASC,
                CASE WHEN endsAt > ? THEN startsAt END ASC,
                startsAt DESC
       LIMIT ? OFFSET ?`,
  ).all(want, now, now, pageSize, (page - 1) * pageSize) as Row[];
  return { reservations: rows.map(fromRow), total };
}

/** Moves an active booking's end, checked against every other booking; null if gone or inactive. */
export function updateReservationEnd(
  id: string,
  endsAt: string,
): Reservation | null {
  const tx = getDb().transaction((): Reservation | null => {
    const before = getReservation(id);
    if (!before || !isActiveStatus(before.status)) return null;
    assertFree({ ...before, endsAt }, id);
    const row = prep(
      `UPDATE reservations SET endsAt = ?, updatedAt = ? WHERE id = ? RETURNING *`,
    ).get(endsAt, new Date().toISOString(), id) as Row | undefined;
    return row ? fromRow(row) : null;
  });
  return tx();
}
