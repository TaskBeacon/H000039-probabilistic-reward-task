import { parsePsyflowConfig, TaskSettings, StimBank, TrialBuilder } from "psyflow-web";
import configText from "../config/config.yaml?raw";
import { runTrial } from "../src/run_trial";
import { compute_signal_detection_metrics, generate_prt_schedule, resolve_counterbalance, RewardTracker } from "../src/utils";

it("matches the desktop schedule and compiles the six trial phases", () => {
  const cfg = parsePsyflowConfig(configText);
  const settings = TaskSettings.from_dict(cfg.task_config);
  Object.assign(settings, resolve_counterbalance(101), {triggers: cfg.trigger_config});
  const stimBank = new StimBank(cfg.stim_config);
  for (const [name, width] of [["mouth_short", 41], ["mouth_long", 47]] as const) {
    expect(stimBank.resolve(name)).toMatchObject({type:"rect", width, height:4, pos:[0,-30]});
  }
  for (let i = 0; i < 3; i++) {
    const rows = generate_prt_schedule({
      block_idx:i, n_trials:100, seed:Number(settings.block_seed[i]), rich_stimulus:"short",
      rich_reward_trials:30, lean_reward_trials:10
    });
    expect(rows.filter(r => r.stimulus_type === "short")).toHaveLength(50);
    expect(rows.filter(r => r.reward_role === "rich")).toHaveLength(30);
    expect(rows.filter(r => r.reward_role === "lean")).toHaveLength(10);
    if (!i) {
      const seq = rows.map(r => r.stimulus_type === "short" ? (r.reward_due ? "R" : "r")
        : (r.reward_due ? "L" : "l")).join("");
      expect(seq).toBe("RRrlllrlllllllRllRrrRllllrlLrrRllrrlRrRlllRRRrlRrLrlrRRlRLRlLLlRlRrRrlRllllRRllRRLRrRLLRlLRrrlRRLllr");
    }
    const trial = new TrialBuilder({trial_id:1, block_id:String(i), trial_index:0, condition:"prt"});
    const { units } = runTrial(trial, rows[0], {settings, stimBank, blockIdx:i, rewardTracker:new RewardTracker()}).build();
    expect(units.map(u => u.stim_refs.length)).toEqual([1,3,4,3,1,1]);
    expect(units.every(u => u.export_to_reduced)).toBe(true);
    expect(units[3].response_cfg).toMatchObject({response_trigger:{j:31,f:32},timeout_trigger:33});
  }
});

it("defers same-stimulus rewards, resets pending rewards only, excludes practice and timeouts", () => {
  const tracker = new RewardTracker();
  const act = (stimulus_type: "short" | "long", reward_due: boolean, is_correct: boolean) =>
    tracker.update_trial({stimulus_type, reward_due, is_correct, reward_win:5, reward_loss:0});
  expect(act("short",true,false).pending_after).toBe(1);
  expect(act("long",false,true).reward_delta).toBe(0);
  expect(act("short",true,true)).toMatchObject({pending_before:1,pending_after:1,total_score:5});
  expect(act("short",false,true)).toMatchObject({pending_before:1,pending_after:0,total_score:10});
  act("long",true,false);
  tracker.begin_block();
  expect(act("long",false,true)).toMatchObject({pending_before:0,reward_delta:0,total_score:10});
  const rows = [{practice:true},{stimulus_type:"long",choice_timeout:true}];
  expect(compute_signal_detection_metrics(rows,"short").accuracy).toBeNull();
  const metrics = compute_signal_detection_metrics([...rows,
    {stimulus_type:"short",response_correct:true,reward_delta:5},
    {stimulus_type:"long",response_correct:false}], "short");
  expect(metrics).toMatchObject({n_valid:2,n_timeouts:1,accuracy:0.5,log_d:0,reward_total:5});
  expect(metrics.log_b).toBeGreaterThan(0);
});
