import { execFileSync } from 'node:child_process';
import { createPrivateKey, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Generate disposable public certificate material without sharing the private keys. */
export function makeStationCertificates(name:string) {
  const directory=mkdtempSync(join(tmpdir(),'stoshi-cert-test-'));
  const openssl=(args:string[])=>execFileSync('openssl',args,{cwd:directory,stdio:'pipe'});
  const read=(file:string)=>readFileSync(join(directory,file),'utf8');
  try {
    openssl(['req','-new','-x509','-nodes','-newkey','rsa:2048','-days','2','-subj','/CN=OCPP Test CA',
      '-keyout','ca.key','-out','ca.pem','-addext','basicConstraints=critical,CA:TRUE']);
    openssl(['req','-new','-nodes','-newkey','rsa:2048','-subj','/CN='+name,
      '-keyout','leaf.key','-out','leaf.csr']);
    openssl(['x509','-req','-in','leaf.csr','-CA','ca.pem','-CAkey','ca.key','-CAcreateserial',
      '-days','1','-out','leaf.pem']);
    const signature=sign('sha256',Buffer.from('synthetic fixture firmware'),createPrivateKey(read('leaf.key')));
    return {root:read('ca.pem'),leaf:read('leaf.pem'),csr:read('leaf.csr'),signature:signature.toString('base64')};
  } finally {
    rmSync(directory,{force:true,recursive:true});
  }
}
