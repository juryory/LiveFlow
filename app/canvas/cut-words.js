// Preserve the displayed text exactly. Only attach cut points when the words
// can be aligned without guessing about edited subtitles or normalized numbers.
function alignedWords(segment){
  const {words,text}=segment;
  if(!words?.length)return;
  const result=[];
  let cursor=0;
  const punctuation=/^[\s\p{P}]*$/u;
  for(const word of words){
    if(punctuation.test(word.text))continue;
    const index=text.indexOf(word.text,cursor);
    if(index<0||!punctuation.test(text.slice(cursor,index)))return;
    if(Math.round(word.start*50)>=Math.round(word.end*50))return;
    if(result.length)result.at(-1)[2]+=text.slice(cursor,index);
    result.push([word.start,word.end,result.length?word.text:text.slice(0,index+word.text.length)]);
    cursor=index+word.text.length;
  }
  if(!result.length||!punctuation.test(text.slice(cursor)))return;
  result.at(-1)[2]+=text.slice(cursor);
  return result;
}
function attachWords(doc,transcript){
  if(transcript.provider!=='tencent')return;
  const lookup=new Map(transcript.segments.map(s=>[Math.round(s.start*1000),s]));
  const groups={};
  doc.lines.forEach(([start,end,text],i)=>{
    const s=lookup.get(Math.round(start*1000))||lookup.get(Math.round(start*1000)+1);
    if(!s||Math.abs(s.end-end)>.0011||s.text!==text)return;
    if(doc.turns&&doc.turns[i][2]===null)return;
    const words=alignedWords(s);
    if(words)groups[i]=words;
  });
  if(Object.keys(groups).length)doc.wordGroups=groups;
}
// Keep the original sentence bounds: gaps between word timestamps may still contain speech.
function attachSpeakers(lines,transcript){
  if(!transcript?.segments?.length)throw Error('缺少说话人识别记录，请连接原始语音识别结果。');
  const byTime=new Map();
  for(const s of transcript?.segments||[]){
    const key=Math.round(s.start*1000);
    if(!byTime.has(key))byTime.set(key,[]);
    byTime.get(key).push(s);
  }
  const turns=lines.map(([a,b,text],i)=>{
    const key=Math.round(a*1000);
    const matches=[key,key+1,key-1].flatMap(k=>byTime.get(k)||[]).filter(s=>Math.abs(s.end-b)<.0011&&s.text.replace(/\s*\n\s*/g,' ')===text);
    if(!matches.length)throw Error('第 '+(i+1)+' 条字幕与原始识别记录不匹配，请使用本次识别的原始字幕重新拆分。');
    // The SRT splitter deduplicates equal cues, even when ASR assigned them
    // to different speakers. Never attribute a disputed interval to either.
    const ids=new Set(matches.map(s=>String(s.speaker??'').trim()));
    const [id]=ids;
    return [a,b,ids.size===1&&id&&id!=='-1'?id:null];
  });
  if(!turns.some(t=>t[2]!==null))throw Error('没有可用的说话人编号，请开启语音识别的「说话人区分」并重新识别，或关闭单人模式。');
  turns.forEach((t,i)=>lines[i][3]=t[2]);
  return turns;
}
function expandWords(doc){
  if(!doc.wordGroups)return;
  const lines=[],indices=[],wordIds=[];
  let count=0;
  doc.lines.forEach((line,i)=>{
    indices.push(lines.length);
    const words=doc.wordGroups[i];
    if(words&&doc.candidates.some(c=>line[1]>=c.start-30&&line[0]<=c.end+30)){
      for(const word of words){wordIds.push(lines.length);lines.push(doc.turns?[...word,line[3]]:word);}
      count+=words.length;
    }else lines.push(line);
  });
  indices.push(lines.length);
  for(const c of doc.candidates){
    c.first=indices[c.first];c.last=indices[c.last+1]-1;
  }
  delete doc.wordGroups;
  doc.wordCount=count;
  doc.wordIds=wordIds;
  doc.lines=lines;
  doc.cuts=[];
  for(let i=1;i<lines.length;i++){
    const end=lines[i-1][1],start=lines[i][0];
    if(start-end>.65)doc.cuts.push([end+.16,start-.16]);
  }
}
module.exports={attachSpeakers,attachWords,expandWords};
