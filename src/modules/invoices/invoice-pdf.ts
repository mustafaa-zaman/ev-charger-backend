import PDFDocument from 'pdfkit';
import { fileURLToPath } from 'node:url';

/**
 * Customer invoice PDF with embedded Unicode fonts. Original invoice, tax,
 * credit and settlement records are the financial source of truth.
 * Font files ship in production dependencies, never via a system font path.
 */
export interface InvoicePdfData {
  number:string; issuedAt:Date; supplier:string; currency:string;
  subtotal:string; tax:string; total:string; due:string; status:string;
  items:Array<{description:string;quantity:string;price:string;total:string}>;
}
const latin=fileURLToPath(new URL(
  '../../../node_modules/@fontsource/noto-sans/files/noto-sans-latin-400-normal.woff',
  import.meta.url));
const latinExtended=fileURLToPath(new URL(
  '../../../node_modules/@fontsource/noto-sans/files/noto-sans-latin-ext-400-normal.woff',
  import.meta.url));
const arabic=fileURLToPath(new URL(
  '../../../node_modules/@fontsource/noto-naskh-arabic/files/noto-naskh-arabic-arabic-400-normal.woff',
  import.meta.url));

function clean(value:string):string {
  // Preserve all printable Unicode rather than discarding it to '?'.
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'');
}
const arabicText=(value:string)=>/[\u0600-\u08ff\ufb50-\ufdff\ufe70-\ufeff]/u.test(value);
const latinExtension=(value:string)=>/[\u0100-\u024f\u1e00-\u1eff]/u.test(value);

export async function renderInvoicePdf(data:InvoicePdfData):Promise<Buffer> {
  return new Promise<Buffer>((resolve,reject)=>{
    const buffers:Buffer[]=[];
    const doc=new PDFDocument({size:'A4',margin:44,compress:true,
      info:{Title:'Invoice '+clean(data.number),Author:'EV Charging Platform'}});
    doc.on('data',(chunk:Buffer)=>buffers.push(chunk));
    doc.once('end',()=>resolve(Buffer.concat(buffers)));
    doc.once('error',reject);
    try {
      doc.registerFont('Latin',latin);
      doc.registerFont('LatinExt',latinExtended);
      doc.registerFont('Arabic',arabic);

      const line=(value:string,options?:{size?:number;emphasis?:boolean})=>{
        const text=clean(value);
        const isArabic=arabicText(text);
        doc.font(isArabic?'Arabic':latinExtension(text)?'LatinExt':'Latin')
          .fontSize(options?.size??10)
          .fillColor(options?.emphasis?'#121212':'#303030')
          .text(text,{
            width:505,
            align:isArabic?'right':'left',
            lineGap:3,
            paragraphGap:4,
            features:isArabic?['rlig','liga','calt']:['liga'],
          });
      };
      line('INVOICE',{size:19,emphasis:true});
      line('Supplier');
      line(data.supplier,{size:12});
      line('Invoice number: '+data.number);
      line('Issued: '+data.issuedAt.toISOString());
      line('Status: '+data.status);
      line('Currency: '+data.currency);
      doc.moveDown(.5);
      line('Items',{size:13,emphasis:true});
      for(const item of data.items){
        line(item.description);
        line('Quantity '+item.quantity+'  x  '+item.price+'  =  '+item.total);
      }
      doc.moveDown(.6);
      line('Subtotal: '+data.subtotal+' '+data.currency);
      line('Tax: '+data.tax+' '+data.currency);
      line('Total: '+data.total+' '+data.currency,{emphasis:true});
      line('Amount due at issue: '+data.due+' '+data.currency,{emphasis:true});
      doc.moveDown(.5);
      line('This invoice records the applicable reservation or measured charging service.');
      doc.end();
    } catch(error) { reject(error); }
  });
}
