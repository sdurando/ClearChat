import type { Link, Paragraph, PhrasingContent, Root, RootContent } from "mdast";
import { wikiEvidenceTarget } from "../shared/wiki-evidence-link";
import { isWikiTableIntroduction } from "../shared/wiki-plan-tables";

const LABEL = /^\s*(?:表格来源|原文来源|Table source|Original source|Source references?)\s*$/iu;
const paragraphText = (node: Paragraph) => node.children.map(child =>
  child.type==="text" ? child.value : "children" in child ? child.children.map(part=>part.type==="text"?part.value:"").join("") : "").join("");

/** Strips trailing sentence punctuation and extra spacing before CJK parens so table captions read cleanly beside the Source pill. */
function tidyTableHeadingChildren(children: PhrasingContent[]): PhrasingContent[] {
  const next = children.map(child => child.type === "text"
    ? { ...child, value: child.value.replace(/\s+（/gu, "（") }
    : child);
  for (let i = next.length - 1; i >= 0; i--) {
    const node = next[i];
    if (node.type === "text") {
      const cleaned = node.value.replace(/[。.]+\s*$/u, "").trimEnd();
      next[i] = { ...node, value: cleaned };
      break;
    }
    if ("children" in node && Array.isArray(node.children)) {
      next[i] = { ...node, children: tidyTableHeadingChildren(node.children as PhrasingContent[]) } as PhrasingContent;
      break;
    }
  }
  return next;
}

function sourceLine(node: RootContent|undefined) {
  if (node?.type!=="paragraph" || node.children[0]?.type!=="text" || !LABEL.test(node.children[0].value)) return [];
  const rest=node.children.slice(1);
  return rest.every(child=>child.type==="link"&&Boolean(wikiEvidenceTarget(child.url)) || child.type==="text"&&!child.value.trim())
    ? rest.filter((child):child is Link=>child.type==="link") : [];
}

/** Application links stay attached to the table that supplied them. Combined
 * tables keep numbered references on each row and use one source menu. */
export function readerWikiTableSources({zh}:{zh:boolean}) {
  return (tree:Root) => {
    const output:RootContent[]=[];
    for(let index=0;index<tree.children.length;index++){
      const table=tree.children[index];
      if(table.type!=="table"){output.push(table);continue;}
      const next=sourceLine(tree.children[index+1]);
      const previous=output.at(-1);
      const before=output.at(-2)?.type==="table"?[]:sourceLine(previous);
      const dedupeKey=(url:string)=>{const target=wikiEvidenceTarget(url);return target?.table?`table:${target.table}`:url;};
      const refs=new Map<string,Link>();
      for(const link of [...before,...next]){const key=dedupeKey(link.url);if(!refs.has(key))refs.set(key,link);}
      for(const row of table.children)for(const cell of row.children)for(const child of cell.children)
        if(child.type==="link"&&wikiEvidenceTarget(child.url)?.table){const key=dedupeKey(child.url);if(!refs.has(key))refs.set(key,child);}
      if(!refs.size){
        const intro = output.at(-1);
        if (intro?.type === "paragraph" && isWikiTableIntroduction(paragraphText(intro))) {
          output.pop();
          output.push({ type: "blockquote", data: { hName: "atlas-table-heading" }, children: [
            { type: "paragraph", children: tidyTableHeadingChildren(intro.children) },
          ] }, table);
        } else {
          output.push(table);
        }
        continue;
      }
      if(before.length)output.pop();
      if(next.length)index++;
      const intro=output.at(-1);
      const rawTitle=intro?.type==="paragraph"&&isWikiTableIntroduction(paragraphText(intro))
        ? (output.pop(),intro.children)
        : intro?.type==="heading"&&intro.depth>=4&&before.length
          ? (output.pop(),[{type:"strong" as const,children:intro.children}])
          : [];
      const title = rawTitle.length ? tidyTableHeadingChildren(rawTitle) : [];
      const label=zh?"来源":"Source";
      const links=[...refs.values()].map((link,at):Link=>({...link,children:[{type:"text",value:refs.size===1?label:`${label} ${at+1}`}]}));
      const numbers=new Map([...refs.keys()].map((key,at)=>[key,at+1]));
      for(const row of table.children)for(const cell of row.children)cell.children=cell.children.map(child=>{
        const number=child.type==="link"?numbers.get(dedupeKey(child.url)):undefined;
        return number?{type:"text",value:refs.size===1?label:`${label} ${number}`}:child;
      });
      output.push({type:"blockquote",data:{hName:"atlas-table-heading"},children:[
        {type:"paragraph",children:title},
        {type:"paragraph",children:links},
      ]},table);
    }
    tree.children=output;
  };
}
