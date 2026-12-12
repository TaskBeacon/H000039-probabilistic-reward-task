import { PythonRandom } from "psyflow-web";

export type StimulusType = "short" | "long";
export type RewardRole = "rich" | "lean" | "none" | "practice";

export type CounterbalanceAssignment = {
  short_key: string;
  long_key: string;
  rich_stimulus: StimulusType;
  counterbalance_id: number;
};

export type PRTScheduleRow = {
  block_idx: number;
  trial_idx: number;
  stimulus_type: StimulusType;
  rich_stimulus: StimulusType;
  reward_due: boolean;
  reward_role: RewardRole;
};

export type RewardOutcome = {
  reward_delivered: boolean;
  reward_delta: number;
  total_score: number;
  pending_before: number;
  pending_after: number;
};

export type PRTTrialSummary = {
  rich_correct: number;
  rich_incorrect: number;
  lean_correct: number;
  lean_incorrect: number;
  accuracy: number | null;
  n_valid: number;
  n_timeouts: number;
  reward_total: number;
  log_b: number | null;
  log_d: number | null;
};

// Match Python random.sample, keeping the original desktop schedule.
function sampleIndices(indices: number[], count: number, rng: PythonRandom): Set<number> {
  const selected = new Set<number>();
  const poolLimit = 21 + (count > 5 ? 4 ** Math.ceil(Math.log(3 * count) / Math.log(4)) : 0);
  if (indices.length <= poolLimit) {
    const pool = [...indices];
    for (let i = 0; i < count; i++) {
      const j = rng.randBelow(pool.length);
      selected.add(pool[j]);
      const last = pool.pop()!;
      if (j < pool.length) pool[j] = last;
    }
  } else {
    while (selected.size < count) selected.add(indices[rng.randBelow(indices.length)]);
  }
  return selected;
}

function formatConditionId(stimulusType: StimulusType, richStimulus: StimulusType, rewardDue: boolean): string {
  return `${stimulusType}_${stimulusType === richStimulus ? "rich" : "lean"}_${rewardDue ? "due" : "standard"}`;
}

export function normalize_stimulus_type(value: unknown): StimulusType {
  const token = String(value ?? "").trim().toLowerCase();
  if (token === "short" || token === "s" || token === "left") {
    return "short";
  }
  if (token === "long" || token === "l" || token === "right") {
    return "long";
  }
  throw new Error(`Unsupported stimulus type: ${String(value)}`);
}

export function build_condition_id(
  stimulusType: unknown,
  richStimulus: unknown,
  rewardDue: boolean
): string {
  return formatConditionId(
    normalize_stimulus_type(stimulusType),
    normalize_stimulus_type(richStimulus),
    rewardDue
  );
}

export function resolve_counterbalance(subject_id: number, shortKey = "f", longKey = "j"): CounterbalanceAssignment {
  const code = Number(subject_id) % 4;
  const short_key = code % 2 ? longKey : shortKey;
  const long_key = code % 2 ? shortKey : longKey;
  const rich_stimulus = code === 0 || code === 1 ? "short" : "long";
  return {
    short_key,
    long_key,
    rich_stimulus,
    counterbalance_id: code
  };
}

export function get_correct_key(stimulusType: unknown, short_key: string, long_key: string): string {
  return normalize_stimulus_type(stimulusType) === "short" ? short_key : long_key;
}

export function generate_prt_schedule(options: {
  block_idx: number;
  n_trials: number;
  seed: number;
  rich_stimulus: StimulusType;
  rich_reward_trials: number;
  lean_reward_trials: number;
}): PRTScheduleRow[] {
  const trialCount = options.n_trials;
  if (!Number.isInteger(trialCount) || trialCount <= 0 || trialCount % 2 !== 0) {
    throw new Error("PRT blocks require a positive even number of trials.");
  }
  const { rich_reward_trials: richCount, lean_reward_trials: leanCount } = options;
  if (!Number.isInteger(richCount) || !Number.isInteger(leanCount) ||
      leanCount < 0 || richCount < leanCount || richCount > trialCount / 2) {
    throw new Error("Invalid rich/lean reward quotas for block size");
  }
  const richStimulus = normalize_stimulus_type(options.rich_stimulus);
  const leanStimulus = richStimulus === "short" ? "long" : "short";
  const rng = new PythonRandom(options.seed + options.block_idx * 10007);
  const stimuli = rng.shuffle<StimulusType>([
    ...new Array(trialCount / 2).fill(richStimulus),
    ...new Array(trialCount / 2).fill(leanStimulus)
  ]);
  const richIndices = stimuli.flatMap((stimulus, index) => (stimulus === richStimulus ? [index] : []));
  const leanIndices = stimuli.flatMap((stimulus, index) => (stimulus === leanStimulus ? [index] : []));
  const richDue = sampleIndices(richIndices, richCount, rng);
  const leanDue = sampleIndices(leanIndices, leanCount, rng);

  return stimuli.map((stimulusType, zeroBasedIdx) => {
    const rewardDue = richDue.has(zeroBasedIdx) || leanDue.has(zeroBasedIdx);
    const rewardRole = richDue.has(zeroBasedIdx) ? "rich" : leanDue.has(zeroBasedIdx) ? "lean" : "none";
    return {
      block_idx: Number(options.block_idx ?? 0),
      trial_idx: zeroBasedIdx + 1,
      stimulus_type: stimulusType,
      rich_stimulus: richStimulus,
      reward_due: rewardDue,
      reward_role: rewardRole
    };
  });
}

export class RewardTracker {
  private pending: Record<StimulusType, number> = { short: 0, long: 0 };
  private score = 0;

  peek(): number {
    return this.score;
  }

  begin_block(): void {
    this.pending = { short: 0, long: 0 };
  }

  update_trial(options: {
    stimulus_type: StimulusType;
    reward_due: boolean;
    is_correct: boolean;
    reward_win: number;
    reward_loss: number;
  }): RewardOutcome {
    const stimulus = options.stimulus_type;
    const before = this.pending[stimulus];
    if (options.reward_due) this.pending[stimulus] += 1;
    const delivered = options.is_correct && this.pending[stimulus] > 0;
    if (delivered) this.pending[stimulus] -= 1;
    const delta = delivered ? options.reward_win : options.reward_loss;
    this.score += delta;
    return {
      reward_delivered: delivered,
      reward_delta: delta,
      total_score: this.score,
      pending_before: before,
      pending_after: this.pending[stimulus]
    };
  }
}

export function compute_signal_detection_metrics(
  trials: Array<Record<string, unknown>>,
  rich_stimulus: unknown
): PRTTrialSummary {
  const rich = normalize_stimulus_type(rich_stimulus);
  const lean = rich === "short" ? "long" : "short";
  const list = trials.filter(row => !row.practice);

  const count = (stimulus: StimulusType, correct: boolean): number =>
    list.filter(
      (trial) =>
        normalize_stimulus_type(trial.stimulus_type) === stimulus &&
        Boolean(trial.response_correct ?? false) === correct &&
        !Boolean(trial.choice_timeout ?? false)
    ).length;

  const richCorrect = count(rich, true);
  const richIncorrect = count(rich, false);
  const leanCorrect = count(lean, true);
  const leanIncorrect = count(lean, false);
  const valid = richCorrect + leanCorrect + richIncorrect + leanIncorrect;
  const both = richCorrect + richIncorrect > 0 && leanCorrect + leanIncorrect > 0;
  const rewardTotal = list.reduce((sum, trial) => sum + Number(trial.reward_delta ?? 0), 0);
  const accuracy = valid ? (richCorrect + leanCorrect) / valid : null;

  const log_b = 0.5 * Math.log(
    ((richCorrect + 0.5) / (richIncorrect + 0.5)) * ((leanIncorrect + 0.5) / (leanCorrect + 0.5))
  );
  const log_d = 0.5 * Math.log(
    ((richCorrect + 0.5) / (richIncorrect + 0.5)) * ((leanCorrect + 0.5) / (leanIncorrect + 0.5))
  );

  return {
    rich_correct: richCorrect,
    rich_incorrect: richIncorrect,
    lean_correct: leanCorrect,
    lean_incorrect: leanIncorrect,
    accuracy,
    reward_total: rewardTotal,
    n_valid: valid,
    n_timeouts: list.length - valid,
    log_b: both ? log_b : null,
    log_d: both ? log_d : null
  };
}

export default {
  RewardTracker,
  build_condition_id,
  compute_signal_detection_metrics,
  generate_prt_schedule,
  get_correct_key,
  normalize_stimulus_type,
  resolve_counterbalance
};
