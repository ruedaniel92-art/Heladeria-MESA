// Code 39 wide elements, from the first bar to the last. No web fonts.
const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%*';
const masks = [
  0x034,0x121,0x061,0x160,0x031,0x130,0x070,0x025,0x124,0x064,
  0x109,0x049,0x148,0x019,0x118,0x058,0x00d,0x10c,0x04c,0x01c,
  0x103,0x043,0x142,0x013,0x112,0x052,0x007,0x106,0x046,0x016,
  0x181,0x0c1,0x1c0,0x091,0x190,0x0d0,0x085,0x184,0x0c4,0x0a8,
  0x0a2,0x08a,0x02a,0x094
];

export function code39(code) {
  if (!code || [...code].some(c => c === '*' || !alphabet.includes(c))) return '';
  let x = 14, bars = '';
  for (const c of '*' + code + '*') {
    const mask = masks[alphabet.indexOf(c)];
    for (let i = 0; i < 9; i++) {
      const w = (mask & (256 >> i)) ? 3 : 1;
      if (i % 2 === 0) bars += '<rect x="' + x + '" width="' + w + '" height="46"/>';
      x += w;
    }
    x++;
  }
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + (x+13) + ' 46" shape-rendering="crispEdges">' + bars + '</svg>';
}

function read39(runs) {
  let text = '';
  for (let i = 0; i+8 < runs.length; i += 10) {
    const group = runs.slice(i,i+9);
    const sorted = group.slice().sort((a,b) => a-b);
    if (sorted[6] < sorted[5] * 1.25 || sorted[8] > sorted[6]*2) return '';
    const mask = group.reduce((value,w) => value*2 + Number(w >= sorted[6]),0);
    const c = alphabet[masks.indexOf(mask)];
    if (!c || (!i && c !== '*')) return '';
    if (i && c === '*') return text;
    if (i) text += c;
  }
  return '';
}

// EAN-13 (including UPC-A with leading zero) and EAN-8. Check parity,
// separators, quiet zones and the check digit before accepting a camera read.
const digits = ['3211','2221','2122','1411','1132','1231','1114','1312','1213','3112'];
const parity = ['LLLLLL','LLGLGG','LLGGLG','LLGGGL','LGLLGG','LGGLLG','LGGGLL','LGLGLG','LGLGGL','LGGLGL'];
function ean(runs, half) {
  if (runs.length !== 11 + half * 8) return '';
  const scale = runs.reduce((a,b)=>a+b,0) / (11 + half*14);
  const pattern = runs.map(w => Math.round(w/scale)).join('');
  const mid = 3+half*4;
  if (!pattern.startsWith('111') || !pattern.endsWith('111') || pattern.slice(mid,mid+5) !== '11111') return '';
  let code = '', types = '';
  for (let i=0; i<half*2; i++) {
    const at = 3 + i*4 + (i>=half ? 5 : 0);
    const symbol = pattern.slice(at,at+4);
    let n = digits.indexOf(symbol);
    if (i<half) {
      types += n<0 ? 'G' : 'L';
      if (n<0) n = digits.indexOf([...symbol].reverse().join(''));
    }
    if (n<0) return '';
    code += n;
  }
  if (half === 6) {
    const first = parity.indexOf(types);
    if (first<0) return '';
    code = first + code;
  } else if (types !== 'LLLL') return '';
  return [...code].reverse().reduce((sum,d,i)=>sum+Number(d)*(i%2?3:1),0)%10 ? '' : code;
}

export function readLine(gray) {
  let lo = 255, hi = 0;
  for (const g of gray) { lo = Math.min(lo,g); hi = Math.max(hi,g); }
  if (hi-lo < 55) return '';
  const runs = [0];
  for (const g of gray) {
    if ((g < (lo+hi)/2) !== Boolean((runs.length-1)%2)) runs.push(0);
    runs[runs.length-1]++;
  }
  for (let i=1; i+28<runs.length; i+=2) {
    if (runs[i-1]<runs[i]*4) continue;
    for (let j=i+29; j<runs.length && j-i<=659; j+=2) {
      if (runs[j]<runs[j-1]*4) continue;
      const width = j-i;
      if (width!==59 && width!==43 && width%10!==9) continue;
      const chunk = runs.slice(i,j);
      const read = list => (width%10===9 && read39(list)) || ean(list,width===43?4:6);
      const value = read(chunk) || read(chunk.reverse());
      if (value) return value;
    }
  }
  return '';
}

export function readFrame(video, canvas) {
  if (!video.videoWidth) return '';
  canvas.width = video.videoWidth;
  canvas.height = 5;
  const ctx = canvas.getContext('2d',{willReadFrequently:true});
  for (let i=0;i<5;i++) {
    ctx.drawImage(video,0,video.videoHeight*(.44 + i*.03),canvas.width,1,0,i,canvas.width,1);
    const pixels = ctx.getImageData(0,i,canvas.width,1).data;
    const line = new Uint8Array(canvas.width);
    for (let x=0;x<line.length;x++) line[x] = (pixels[x*4]+pixels[x*4+1]*2+pixels[x*4+2])/4;
    const value = readLine(line);
    if (value) return value;
  }
  return '';
}
