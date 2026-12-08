// Bounded goods-only CSV import. No remote store, spreadsheet formulas or updates.
import {INPUT_LIMITS} from './config.mjs';
export const CATALOG_CSV_TEMPLATE='title,price,stock,lowStockThreshold\r\nقميص قطني,250.00,20,5\r\n';
export function parseCatalogCsv(csv){
 const fail=code=>({error:400,code,message:'راجع صيغة CSV: title,price,stock,lowStockThreshold. حتى 200 منتج سلعي، سعر بالجنيه إلى منزلتين ومخزون وحد تنبيه صحيحان.'});
 if(typeof csv!=='string'||Buffer.byteLength(csv,'utf8')>100000||csv.includes('\0'))return fail('csv_size');
 csv=csv.replace(/^\uFEFF/,'');const records=[];let row=[],cell='',quoted=false,closed=false;
 for(let i=0;i<csv.length;i++){
  const c=csv[i];
  if(quoted){if(c==='"'){if(csv[i+1]==='"'){cell+='"';i++;}else{quoted=false;closed=true;}}else cell+=c;continue;}
  if(c==='"'){if(cell||closed)return fail('csv_syntax');quoted=true;continue;}
  if(c===','||c==='\n'||c==='\r'){row.push(cell);cell='';closed=false;if(c!==','){if(c==='\r'&&csv[i+1]==='\n')i++;if(row.some(x=>x!==''))records.push(row);row=[];if(records.length>201)return fail('csv_rows');}continue;}
  if(closed)return fail('csv_syntax');cell+=c;
 }
 if(quoted)return fail('csv_syntax');row.push(cell);if(row.some(x=>x!==''))records.push(row);
 if(records.length<2||records.length>201||records[0].join(',')!=='title,price,stock,lowStockThreshold')return fail('csv_header');
 const rows=[],seen=new Set();for(let i=1;i<records.length;i++){
  const a=records[i];if(a.length!==4)return fail('csv_columns');const title=a[0].trim();
  if(!title||title.length>INPUT_LIMITS.title||/[\r\n\t\p{Cc}]/u.test(title)||/^[=+@-]/.test(title)||seen.has(title))return fail('csv_title');
  if(!/^(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/.test(a[1])||Number(a[1])>INPUT_LIMITS.priceMax)return fail('csv_price');
  if(!/^(?:0|[1-9]\d*)$/.test(a[2])||Number(a[2])>INPUT_LIMITS.stockMax)return fail('csv_stock');
  if(a[3]!==''&&(!/^(?:0|[1-9]\d*)$/.test(a[3])||Number(a[3])>INPUT_LIMITS.stockMax))return fail('csv_threshold');
  seen.add(title);rows.push({title,price:Number(a[1]),stock:Number(a[2]),lowStockThreshold:a[3]===''?null:Number(a[3])});
 }return {rows};
}

// No title mutation for spreadsheet safety: refuse unsafe/unroundtrippable catalogs
// as a whole instead of adding apostrophes or silently omitting goods.
export function exportCatalogCsv(rows) {
 if(rows.length>200)return {error:409,code:'catalog_export_limit',message:'التصدير حتى 200 منتج سلعي. لم يُنشأ ملف جزئي'};
 const cell=v=>'"'+String(v).replace(/"/g,'""')+'"';
 const csv='title,price,stock,lowStockThreshold\r\n'+rows.map(r=>[cell(r.title),Number(r.price).toFixed(2),String(r.stock),r.lowStockThreshold==null?'':String(r.lowStockThreshold)].join(',')).join('\r\n')+(rows.length?'\r\n':'');
 if(!rows.length)return {csv,count:0};
 const parsed=parseCatalogCsv(csv);
 if(parsed.error||parsed.rows.some((r,i)=>r.title!==rows[i].title||r.price!==Number(rows[i].price)))return {error:409,code:'catalog_export_not_roundtrippable',message:'التصدير متوقف: راجع أسماء السلع المكررة أو التي تبدأ برمز معادلة، وأرقام السعر والمخزون وحد التنبيه. لم يتغير أي اسم ولم يُنشأ ملف جزئي'};
 return {csv,count:rows.length};
}
