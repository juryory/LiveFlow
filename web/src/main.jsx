import React from 'react';
import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/style.css';
import './style.css';
import './status.css';
import './canvas/product.css';
import CanvasApp from './canvas/CanvasApp';

const root=createRoot(document.getElementById('root'));
if(new URLSearchParams(location.search).get('view')==='studio'){
 document.title='LiveFlow · 选片工作台';
 import('./canvas/Studio').then(({default:Studio})=>root.render(<Studio/>));
}else root.render(<CanvasApp/>);
