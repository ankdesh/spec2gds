/** Repeated live inference evaluation; never route requests to canned fixtures. */
import { resolveLiveScenarioEnvironment } from "../focused-lists/provider_patch.js";
import { selectedEvaluationCases } from "./generalization_state.js";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const args = process.argv.slice(2);
function option(name: string, fallback: string): string { const index=args.indexOf(name); return index<0 ? fallback : args[index+1] || fallback; }
const manifest=JSON.parse(readFileSync(join(root,"tests/evaluation/rtl/cases.json"),"utf8"));
const output=resolve(option("--output",join(root,"tests/ui-scenarios/results",`generalization-${Date.now()}`)));
mkdirSync(output,{recursive:true});
const runs: any[]=[];
try {
  resolveLiveScenarioEnvironment();
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error);
  writeFileSync(join(output, "summary.json"), JSON.stringify({
    status: "unverified", reason, cases: manifest.cases.map((item: any) => item.id),
  }, null, 2));
  throw error;
}
const repeats=Number(option("--repeats",String(manifest.live_repeats)));
if(!Number.isSafeInteger(repeats)||repeats<1) throw new Error("--repeats must be a positive integer.");
const selected=option("--case","");
const cases=selectedEvaluationCases<any>(manifest.cases,selected);
for(const item of cases) for(let repeat=0;repeat<repeats;repeat++) {
  const destination=join(output,`${item.id}-${repeat+1}`);
  const argv=["--import","tsx",join(root,"tests/ui-scenarios/runner/run_scenario.ts"),"--scenario","generalization","--live-model","--eval-case",item.id,"--output",destination];
  const benchmark=option("--benchmark-root",""); if(benchmark) argv.push("--benchmark-root",benchmark);
  const run=spawnSync(process.execPath,argv,{cwd:join(root,"tests/ui-scenarios"),stdio:"inherit",timeout:600000});
  const stagesPath=join(destination,"evaluation-stages.json");
  const stages=existsSync(stagesPath) ? JSON.parse(readFileSync(stagesPath,"utf8")) :
    {creation:{status:"unverified"},simulation:{status:"unverified"},refinement:{status:"unverified"}};
  runs.push({case:item.id,repeat:repeat+1,status:run.status===0?"passed":"failed",stages,output:destination,error:run.error?.message});
  const stage_counts=Object.fromEntries(["creation","simulation","refinement"].map(stage=>[stage,
    Object.fromEntries(["passed","failed","unverified"].map(status=>[status,runs.filter(item=>item.stages[stage].status===status).length]))]));
  writeFileSync(join(output,"summary.json"),JSON.stringify({status:runs.length===cases.length*repeats?"completed":"running",expected_runs:cases.length*repeats,runs,stage_counts,document_quality:"requires rubric review; deterministic functional passes do not imply document quality"},null,2));
}
process.exitCode=runs.some(run=>run.status!=="passed")?1:0;
