const DEMO = `
const [level,setLevel]=DIL.useState(5,{key:"level"});
const [tab,setTab]=DIL.useState("chart",{key:"tab"});
DIL.render(__dil.jsx(__dil.Fragment,null,
  __dil.jsx("text",null,"卡片前的 Markdown"),
  __dil.jsx("card",null,
    __dil.jsx("segmented-control",{value:tab,onChange:setTab,options:[{value:"chart",label:"图表"},{value:"table",label:"数据"}]}),
    __dil.jsx("slider",{value:level,min:0,max:10,onChange:setLevel}),
    __dil.jsx("text",null,"数值："+level),
    tab==="chart"?__dil.jsx("chart",{xAxis:"name",data:[{name:"A",value:2},{name:"B",value:level}],series:[{dataKey:"value"}]}):__dil.jsx("text",null,"数据视图")),
  __dil.jsx("text",null,"两张卡片之间的 Markdown"),
  __dil.jsx("card",null,__dil.jsx("text",null,"联动："+level)),
  __dil.jsx("text",null,"卡片后的 Markdown")));
`;
const broken = 'fetch("https://example.invalid/not-allowed").catch(()=>{});throw Error("Broken card");';
module.exports = {DEMO, broken};
