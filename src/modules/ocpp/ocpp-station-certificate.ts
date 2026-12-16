import { spawn } from 'node:child_process';
import { createHash, createPublicKey, X509Certificate } from 'node:crypto';

export async function verifyStationCsr(pem:string,identity:string):Promise<string|null>{
  if(pem.length>5500||!/^-----BEGIN CERTIFICATE REQUEST-----[\r\n][A-Za-z0-9+/=\r\n]+-----END CERTIFICATE REQUEST-----\s*$/.test(pem))
    return null;
  // OpenSSL checks the request's proof of possession. The public request is
  // passed over stdin and tool output is never written to application logs.
  return new Promise(resolve=>{
    const binary=spawn('openssl',['req','-verify','-noout','-subject','-nameopt','RFC2253','-pubkey'],
      {stdio:['pipe','pipe','pipe'],timeout:3000});
    let output='',verification='';
    binary.stdin.on('error',()=>{});
    binary.stdout.setEncoding('utf8').on('data',(part:string)=>{
      output+=part;
      if(output.length>8192)binary.kill();
    });
    binary.stderr.setEncoding('utf8').on('data',(part:string)=>{
      verification+=part;
      if(verification.length>1024)binary.kill();
    });
    binary.once('error',()=>resolve(null));
    binary.once('close',code=>{
      // Some OpenSSL versions exit successfully even when verification fails.
      if(code!==0||!/^(?:Certificate request self-signature verify OK|verify OK)\s*$/m.test(verification))
        return resolve(null);
      const names=output.split('\n').find(line=>line.startsWith('subject='))?.slice(8)
        .split(/(?<!\\)[,+]/).map(value=>value.trim()).filter(value=>value.startsWith('CN='));
      const key=output.match(/-----BEGIN PUBLIC KEY-----[\s\S]*?-----END PUBLIC KEY-----/);
      if(names?.length!==1||names[0]!==('CN='+identity)||!key)return resolve(null);
      try {
        const publicKey=createPublicKey(key[0]);
        if(!['ec','rsa'].includes(publicKey.asymmetricKeyType??'')||
            publicKey.asymmetricKeyType==='rsa'&&(publicKey.asymmetricKeyDetails?.modulusLength??0)<2048)
          return resolve(null);
        resolve(createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('hex'));
      } catch {resolve(null);}
    });
    binary.stdin.end(pem);
  });
}

export function stationCertificateMatches(chain:string,publicKeyDigest:string):boolean {
  try{
    const parts=chain.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g)??[];
    if(parts.length<2||parts.length>6||chain.replace(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g,'').trim())
      return false;
    const certs=parts.map(pem=>new X509Certificate(pem));
    const leaf=certs[0]!;
    return !leaf.ca&&createHash('sha256').update(leaf.publicKey.export({type:'spki',format:'der'}))
      .digest('hex')===publicKeyDigest&&certs.every((cert,i)=>{
        if(Date.parse(cert.validFrom)>Date.now()||Date.parse(cert.validTo)<=Date.now())return false;
        const issuer=certs[i+1];
        return !issuer||(issuer.ca&&cert.checkIssued(issuer)&&cert.verify(issuer.publicKey));
      });
  }catch{return false;}
}
