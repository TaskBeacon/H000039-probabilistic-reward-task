import { TrialBuilder, set_trial_context, type StimBank, type TaskSettings, type TrialSnapshot } from "psyflow-web";
import {
  build_condition_id, get_correct_key, RewardTracker,
  type PRTScheduleRow, type RewardOutcome
} from "./utils";

type RunTrialOptions = {
  settings: TaskSettings;
  stimBank: StimBank;
  rewardTracker: RewardTracker;
  blockIdx: number;
  practice?: boolean;
  practiceIndex?: number;
};

type Outcome = RewardOutcome & {
  response_key: string | null;
  response_raw_key: string | null;
  response_correct: boolean | null;
  choice_timeout: boolean;
  choice_forced: boolean;
  choice_rt: number | null;
};

export function runTrial(trial: TrialBuilder, condition: PRTScheduleRow, options: RunTrialOptions): TrialBuilder {
  const { settings, stimBank, rewardTracker, blockIdx } = options;
  const practice = Boolean(options.practice);
  const prefix = practice ? "practice_" : "exp_";
  const { stimulus_type: stimulus, rich_stimulus: rich, reward_due: due } = condition;
  const conditionId = build_condition_id(stimulus, rich, due);
  const shortKey = String(settings.short_key);
  const longKey = String(settings.long_key);
  const correctKey = get_correct_key(stimulus, shortKey, longKey);
  const triggers = settings.triggers as Record<string, number>;
  const fields = {
    ...condition, condition_id: conditionId, trial_kind: practice ? "practice" : "experimental",
    practice, practice_index: options.practiceIndex ?? null, subject_id: settings.subject_id,
    run_mode: settings.preview_mode === "demo" ? "demo" : "human",
    schedule_seed: practice ? null : Number(settings.block_seed[blockIdx]) + blockIdx * 10007,
    counterbalance_id: settings.counterbalance_id,
    short_key: shortKey, long_key: longKey, correct_key: correctKey
  };
  for (const [key, value] of Object.entries(fields)) trial.setTrialState(key, value);

  const context = (stage: string, duration: number, validKeys: string[] = []) => ({
    trial_id: trial.trial_id, block_id: trial.block_id, condition_id: conditionId,
    phase: prefix + stage, deadline_s: duration, valid_keys: validKeys,
    task_factors: { ...fields, stage: prefix + stage }
  });
  const show = (stage: string, ids: string[], duration: number, trigger: number) => {
    const unit = trial.unit(prefix + stage).addStim(...ids.map(id => stimBank.get(id)));
    set_trial_context(unit, { ...context(stage, duration), stim_id: ids.join("+") });
    unit.show({ duration, onset_trigger: trigger }).to_dict();
  };

  const face = ["face_outline", "eye_left", "eye_right"];
  show("fixation", ["fixation"], Number(practice ? settings.practice_fixation_duration : settings.pre_face_duration),
       triggers.pre_face_onset);
  show("face_preview", face, Number(settings.pre_face_duration), triggers.face_preview_onset);
  show("mouth_flash", [...face, "mouth_" + stimulus], Number(settings.mouth_flash_duration), triggers.mouth_flash_onset);

  const responsePhase = prefix + "response";
  const response = trial.unit(responsePhase).addStim(...face.map(id => stimBank.get(id)));
  const keys = [shortKey, longKey];
  const duration = Number(settings.response_duration);
  const keyCodes = { [shortKey]: triggers.short_response, [longKey]: triggers.long_response };
  set_trial_context(response, { ...context("response", duration, keys), stim_id: face.join("+") });
  response.captureResponse({
    keys, duration, correct_keys: [correctKey], onset_trigger: triggers.response_onset,
    response_trigger: keyCodes, timeout_trigger: triggers.response_timeout
  }).set_state({
    response_trigger: (s: TrialSnapshot) => keyCodes[String(s.units[responsePhase].response)] ?? null,
    timeout_trigger: (s: TrialSnapshot) => s.units[responsePhase].timeout_triggered ? triggers.response_timeout : null,
    outcome: (s: TrialSnapshot): Outcome => {
      const state = s.units[responsePhase];
      const key = keys.includes(String(state.response)) ? String(state.response) : null;
      const correct = key === null ? null : key === correctKey;
      // Compilation runs before any responses. Reset pending rewards here at actual block entry.
      if (!practice && condition.trial_idx === 1) rewardTracker.begin_block();
      const result = practice ? {
        reward_delivered: false, reward_delta: 0, total_score: 0, pending_before: 0, pending_after: 0
      } : rewardTracker.update_trial({
        stimulus_type: stimulus, reward_due: due, is_correct: correct === true,
        reward_win: Number(settings.reward_win), reward_loss: Number(settings.reward_loss)
      });
      return {
        ...result, response_key: key, response_raw_key: key, response_correct: correct,
        choice_timeout: key === null, choice_forced: false,
        choice_rt: key !== null && typeof state.rt === "number" ? state.rt : null
      };
    }
  }).to_dict();

  const outcome = (s: TrialSnapshot) => s.units[responsePhase].outcome as Outcome;
  const feedbackId = (s: TrialSnapshot) => {
    const result = outcome(s);
    if (!practice) return result.reward_delivered ? "reward_feedback" : "fixation";
    if (result.choice_timeout) return "practice_feedback_timeout";
    return result.response_correct ? "practice_feedback_correct" : "practice_feedback_incorrect";
  };
  const feedbackDuration = Number(practice ? settings.practice_feedback_duration : settings.reward_feedback_duration);
  const feedback = trial.unit(prefix + "feedback").addStim((s: TrialSnapshot) =>
    outcome(s).reward_delivered
      ? stimBank.get_and_format("reward_feedback", { ...outcome(s) })
      : stimBank.get(feedbackId(s))
  );
  set_trial_context(feedback, { ...context("feedback", feedbackDuration), stim_id: feedbackId });
  feedback.show({
    duration: feedbackDuration,
    onset_trigger: (s: TrialSnapshot) => outcome(s).reward_delivered
      ? triggers.reward_feedback_onset : triggers.neutral_feedback_onset
  }).set_state({
    reward_delivered: (s: TrialSnapshot) => outcome(s).reward_delivered,
    reward_delta: (s: TrialSnapshot) => outcome(s).reward_delta,
    total_score: (s: TrialSnapshot) => outcome(s).total_score,
    pending_before: (s: TrialSnapshot) => outcome(s).pending_before,
    pending_after: (s: TrialSnapshot) => outcome(s).pending_after
  }).to_dict();

  show("iti", ["fixation"], Number(settings.iti_duration), triggers.iti_onset);
  trial.finalize((snapshot, _runtime, helpers) => {
    for (const [key, value] of Object.entries(outcome(snapshot))) helpers.setTrialState(key, value);
  });
  return trial;
}

export { runTrial as run_trial };
export default runTrial;
