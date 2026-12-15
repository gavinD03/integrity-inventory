export type Role = 'tech' | 'manager' | 'owner' | 'sales' | 'dispatch' | 'shop';
export type TicketType = 'load' | 'job' | 'transfer' | 'adjust' | 'receive' | 'reverse' | 'return' | 'build';
export type TicketStatus = 'applied' | 'pending' | 'confirmed' | 'cancelled';

export interface Location {
  id: string;
  name: string;
  kind: 'warehouse' | 'truck';
  active: boolean;
  sort: number;
}

export interface Profile {
  id: string;
  email: string | null;
  full_name: string | null;
  role: Role;
  /** Roles held on top of the primary role (tech, sales, dispatch, shop). */
  extra_roles: Role[];
  truck_id: string | null;
  active: boolean;
}

export interface Settings {
  capital_rate: number;
  shrink_rate: number;
  tier4_addon: number;
  order_cycle_days: number;
  min_days_supply: number;
  max_days_supply: number;
  sl_t1: number;
  sl_t2: number;
  sl_t3: number;
  sl_t4: number;
  sl_critical: number;
  cash_cap: number;
  truck_cost_limit: number;
  quote_gap_flag_pct: number;
  /** Shop "Already built" also takes the parts out of stock. Default off. */
  already_built_deducts?: boolean;
  /** Inventory turns per year to aim for (Analytics). */
  turnover_target?: number;
  accuracy_target?: number;
}

export interface Item {
  id: string;
  name: string;
  sku: string | null;
  category: string | null;
  mode: 'each' | 'box';
  tier: 1 | 2 | 3 | 4;
  critical: boolean;
  serial_tracked: boolean;
  strategy: 'truck' | 'warehouse' | 'job';
  owner: 'manager' | 'owner';
  supplier_id: string | null;
  unit_cost: number;
  units_per_box: number | null;
  monthly_usage: number;
  usage_sd: number;
  lead_days: number;
  supplier: string | null;
  backup_supplier: string | null;
  backup_price: number | null;
  trip_cost: number;
  shelf_life_months: number | null;
  storage_max: number | null;
  truck_par: number;
  min_override: number | null;
  max_override: number | null;
  override_note: string | null;
  usage_source: string;
  active: boolean;
  sku_locked: boolean;
  label_printed_at: string | null;
  notes: string | null;
  needs_confirm: string | null;
  /** Path in the item-images bucket (product photo). */
  image_path?: string | null;
}

export interface PriceBreak {
  id: string;
  item_id: string;
  min_qty: number;
  unit_price: number;
}

export interface TicketLine {
  id: string;
  item_id: string;
  qty: number;
  serial: string | null;
}

export interface Ticket {
  id: string;
  number: number;
  type: TicketType;
  status: TicketStatus;
  from_location_id: string | null;
  to_location_id: string | null;
  job_ref: string | null;
  note: string | null;
  created_by: string | null;
  created_at: string;
  confirmed_at: string | null;
  reverses_ticket_id: string | null;
  reversed_by_ticket_id: string | null;
  flagged: boolean;
  flag_note: string | null;
  audit_id: string | null;
  ticket_lines: TicketLine[];
}

export interface Kit {
  id: string;
  name: string;
  kit_items: { item_id: string; qty: number }[];
}

export interface Audit {
  id: string;
  number: number;
  status: 'open' | 'completed';
  started_by: string | null;
  started_at: string;
  completed_at: string | null;
  notes: string | null;
  order_note: string | null;
}

export interface AuditCount {
  id: string;
  audit_id: string;
  item_id: string;
  location_id: string;
  expected: number;
  counted: number;
  reason: string | null;
  counted_at: string;
}

export interface StockRow {
  item_id: string;
  location_id: string;
  qty: number;
}

export interface Supplier {
  id: string;
  name: string;
  active: boolean;
  notes: string | null;
  email: string | null;
  contact_name: string | null;
  /** Standard lead time; items take it when this supplier is set on them. */
  lead_days: number | null;
}

export interface QuoteRound {
  id: string;
  label: string;
  kind: 'full' | 'top' | null;
  notes: string | null;
  opened_at: string;
  closed_at: string | null;
}

export interface SupplierQuote {
  id: string;
  round_id: string;
  supplier_id: string;
  file_name: string | null;
  uploaded_at: string;
  requested_at: string | null;
  status: 'requested' | 'draft' | 'saved';
  emailed_at: string | null;
  emailed_to: string | null;
}

export interface QuoteLine {
  id: string;
  quote_id: string;
  item_id: string | null;
  requested: boolean;
  sku_raw: string | null;
  description_raw: string | null;
  pieces_per_pack: number | null;
  list_pack_price: number | null;
  list_unit_price: number | null;
  bulk_qty: number | null;
  bulk_unit_price: number | null;
  notes: string | null;
  match_status: 'matched' | 'unmatched' | 'manual' | 'ignored';
}

export type SkuSegment = 'category' | 'material' | 'item' | 'size';

export interface SkuCode {
  id: string;
  segment: SkuSegment;
  code: string;
  label: string;
  active: boolean;
}

export interface ItemBarcode {
  id: string;
  item_id: string;
  code: string;
  pieces_per_scan: number;
  label: string | null;
}

// ---------- Build book, orders, jobs, builds ----------
export type Section = 'finish' | 'tank' | 'head' | 'brine';
export const SECTIONS: { key: Section; label: string; letter: string }[] = [
  { key: 'head', label: 'Head', letter: 'H' },
  { key: 'tank', label: 'Tank', letter: 'T' },
  { key: 'finish', label: 'Finish', letter: 'F' },
  { key: 'brine', label: 'Brine', letter: 'B' },
];
export type PartAction = 'verify' | 'swap' | 'add' | 'remove';

export interface ComponentPart {
  id?: string;
  component_id?: string;
  line_no: number;
  action: PartAction;
  /** Verify lines: what to check (checklist text; never stock). */
  label?: string | null;
  item_id: string | null;
  returns_item_id: string | null;
  spec: string | null;
  qty: number;
}

export interface BuildComponent {
  id: string;
  code: string;
  section: Section;
  name: string;
  revision: string;
  revised_on: string;
  notes: string | null;
  is_none: boolean;
  active: boolean;
  /** Prebuilt unit this is built on (e.g. a complete WS1 valve): comes out of stock as one item; its insides aren't inventoried. */
  base_item_id?: string | null;
  base_qty?: number;
  component_parts?: ComponentPart[];
}

export interface Conflict { component_a: string; component_b: string; note: string | null }

/** A complete system: one component per section plus extra stock items. */
export interface BuildSystem {
  id: string;
  code: string;
  name: string;
  notes: string | null;
  active: boolean;
  /** Which kind of job this system is for (same choices as orders). */
  job_type: JobType;
  system_components: { section: Section; component_id: string }[];
  system_items: { id?: string; item_id: string; qty: number; slot?: JobItemSlot }[];
}

export type OrderStatus = 'pending' | 'ready' | 'printed' | 'built' | 'installed' | 'cancelled';
export type JobType = 'treatment' | 'water_heater' | 'well_pump' | 'bladder_tank';
export type JobItemSlot = 'water_heater' | 'expansion_tank' | 'drain_pan' | 'pump' | 'bladder_tank' | 'pipe1' | 'pipe2' | 'pad' | 'other';

export interface Order {
  id: string;
  number: number;
  customer_name: string;
  address: string;
  requested_install_date: string;
  tech_id: string | null;
  status: OrderStatus;
  notes: string | null;
  created_by: string | null;
  created_at: string;
}

export interface Job {
  id?: string;
  number?: number;
  order_id?: string;
  seq: number;
  job_type: JobType;
  system_id?: string | null;
  pipe1_type: string | null; pipe1_size_in: string | null; pipe1_length_ft: number | null;
  pipe2_type: string | null; pipe2_size_in: string | null; pipe2_length_ft: number | null;
  digging: boolean; pad: boolean; pad_size_in: string | null;
  wall_drill: boolean; wall_type: string | null; wall_hole_size_in: number | null;
  water_source: 'city' | 'well' | null; goals: string[] | null; house_size: string | null;
  wh_fuel: 'gas' | 'electric' | null; wh_gallons: number | null; wh_drain_pan: boolean | null; wh_expansion_tank: boolean | null;
  pump_type: string | null; bladder_tank_size: string | null;
  notes: string | null;
  job_components?: { component_id: string; section: Section }[];
  job_items?: { id?: string; item_id: string; qty: number; slot?: JobItemSlot }[];
  builds?: Build[];
}

export interface Build {
  id: string;
  job_id: string;
  mode: 'build_now' | 'already_built' | 'committed';
  built_by: string | null;
  built_at: string;
  note: string | null;
  reversed_at: string | null;
}

export interface Person { id: string; full_name: string; role: Role; roles: Role[]; truck_id: string | null }
