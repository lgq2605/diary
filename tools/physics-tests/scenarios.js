const SC=require('./scene.json');
const PEN=[4,5,6,7,16],ERASER=8,SHARP=9,RING=12,PHONE=13,RULER=14,BC=17;
const S=[
 {name:'1 unobstructed pen in the diary path',keep:[4],over:{4:{x:.9,z:2.6,a:1.2}}},
 {name:'2 light item (ring, m=.03)',keep:[RING],over:{12:{x:1.4,z:2.5,a:0}}},
 {name:'3 heavier item (phone, m=.2) beside the lock',keep:[PHONE],over:{13:{x:2.6,z:2.6,a:.5}}},
 {name:'4 ring pushed into a phone lying broadside',keep:[RING,PHONE],over:{12:{x:2.0,z:2.2,a:0},13:{x:2.0,z:.9,a:1.2}}},
 {name:'5 three items pushed together (pen, eraser, sharpener)',keep:[4,ERASER,SHARP],over:{4:{x:.3,z:2.9,a:.1},8:{x:1.4,z:2.5,a:.4},9:{x:2.3,z:2.7,a:0}}},
 {name:'6 pen trapped against the organizer wall',keep:[5],over:{5:{x:3.5,z:.3,a:-1.45}}},
 {name:'7 pen pushed to the back edge, lying along the edge',keep:[6],over:{6:{x:1.5,z:-.2,a:.15}}},
 {name:'8 pen pushed to the back edge at 45 degrees',keep:[6],over:{6:{x:1.5,z:-.2,a:.8}}},
 {name:'9 eraser against the back edge beside the organizer',keep:[ERASER],over:{8:{x:3.2,z:-1.2,a:0}}},
 {name:'10 sheet pushed alone to the edge (ridden over)',keep:[2],over:{}},
 {name:'11 sheet with a pen and an eraser lying on it',keep:[2,4,8],over:{}},
 {name:'12 two sheets and two notes',keep:[0,1,10,11],over:{}},
 {name:'13 whole desk (the real scene)',keep:null,over:{}},
 {name:'14 whole desk, frame stall of 0.8 s at 0.3 s and 1.5 s at 1.6 s',keep:null,over:{},times:'stall'},
 {name:'L1 LIMIT: phone pushed exactly end-on into the back edge',keep:[PHONE],over:{13:{x:1.7,z:.5,a:.02}},limit:true},
 {name:'L2 LIMIT: pen pushed exactly end-on into the back edge',keep:[6],over:{6:{x:1.5,z:-.4,a:1.5}},limit:true},
];
module.exports={S};
