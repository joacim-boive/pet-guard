import {homedir} from 'node:os';
import {join} from 'node:path';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {provision} from '../push/index.mjs';

// Run only after verifying the linked project and its permanent production URL.
const site=process.argv[2];
if(!site||!process.argv[3])throw Error('Provide the production origin and the verified Vercel project ID.');
const cwd=fileURLToPath(new URL('../alerts/',import.meta.url));
const project=JSON.parse(readFileSync(join(cwd,'.vercel/project.json')));
if(project.projectId!==process.argv[3])throw Error('Wrong Vercel project.');
process.umask(0o077);
const file=join(homedir(),'Library/Application Support/Pet Guard/push.json');
await provision(file,site);
const {secret}=JSON.parse(readFileSync(file));
const result=spawnSync('vercel',['env','add','PET_GUARD_PAIRING_SECRET','production','--sensitive','--yes','--project',project.projectId],
  {cwd,input:secret,stdio:['pipe','inherit','inherit']});
if(result.error)throw result.error;
process.exitCode=result.status??1;
