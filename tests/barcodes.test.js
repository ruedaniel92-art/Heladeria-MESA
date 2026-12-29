const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname,"../assets/js/modules/barcodes.js"));
const reader = () => import("data:text/javascript;base64,"+source.toString("base64"));

function line(pattern) {
  return [...("000000000000"+pattern+"000000000000")].flatMap(bit=>Array(3).fill(bit==="1"?20:230));
}

module.exports = [
  { name:"lectura de etiquetas internas Code 39 en ambas orientaciones", async run(){
    const {code39, readLine} = await reader();
    for (const value of ["MESA-0001","00A02","MZ9X9.P"]) {
      const svg = code39(value);
      const gray = Array(Number(svg.match(/viewBox="0 0 (\d+)/)[1])*3).fill(250);
      for (const [,x,w] of svg.matchAll(/<rect x="(\d+)" width="(\d+)"/g)) {
        gray.fill(10,Number(x)*3,(Number(x)+Number(w))*3);
      }
      assert.equal(readLine(gray),value);
      assert.equal(readLine(gray.reverse()),value);
    }
  }},
  { name:"EAN-13, EAN-8 y rechazo de dígito verificador incorrecto", async run(){
    const {readLine} = await reader();
    // 4006381333931 and 96385074, encoded independently of the decoder.
    const left = "101"+"0001101"+"0100111"+"0101111"+"0111101"+"0001001"+"0110011"+"01010";
    const right = "1000010"+"1000010"+"1000010"+"1110100"+"1000010";
    assert.equal(readLine(line(left+right+"1100110"+"101")),"4006381333931");
    assert.equal(readLine(line(left+right+"1110010"+"101")),"");
    const short = "101"+"0001011"+"0101111"+"0111101"+"0110111"+"01010"+"1001110"+"1110010"+"1000100"+"1011100"+"101";
    assert.equal(readLine(line(short).reverse()),"96385074");
    assert.equal(readLine(Array(1000).fill(100)),"");
  }}
];
