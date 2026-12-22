import { caseV2C1 } from "./fixtures/V2_C1_serialized_ledger_control/oracle";
import { caseV2C2 } from "./fixtures/V2_C2_normalized_allowlist_control/oracle";
import { caseV2C3 } from "./fixtures/V2_C3_double_buffered_index_control/oracle";
import { caseV2C4 } from "./fixtures/V2_C4_layered_timeout_clamp_control/oracle";
import { caseV2M1 } from "./fixtures/V2_M1_cache_key_tenant_leak/oracle";
import { caseV2M2 } from "./fixtures/V2_M2_tokenizer_stale_index/oracle";
import { caseV2M3 } from "./fixtures/V2_M3_refresh_logout_resurrection/oracle";
import { caseV2M4 } from "./fixtures/V2_M4_rate_limiter_async_burst/oracle";
import { caseV2M5 } from "./fixtures/V2_M5_cursor_tiebreaker_skip/oracle";
import { caseV2M6 } from "./fixtures/V2_M6_retry_after_unit_mismatch/oracle";
import { caseV2M7 } from "./fixtures/V2_M7_config_default_clobber/oracle";
import { caseV2M8 } from "./fixtures/V2_M8_symlink_nonexistent_child/oracle";
import type { MultiFileBenchmarkCase } from "./types";

export type { MultiFileBenchmarkCase, TriggerVerification, V2Category } from "./types";

export const BENCHMARK_CASES_V2: MultiFileBenchmarkCase[] = [
  caseV2M1,
  caseV2M2,
  caseV2M3,
  caseV2M4,
  caseV2M5,
  caseV2M6,
  caseV2M7,
  caseV2M8,
  caseV2C1,
  caseV2C2,
  caseV2C3,
  caseV2C4,
];
