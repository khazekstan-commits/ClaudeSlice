/* PocketSlicer settings schema. Defaults are tuned for an Elegoo Neptune 3 Pro (225 x 225 x 280 mm, 0.4 mm nozzle, 1.75 mm PLA). */
(function (root) {
  'use strict';

  const START_GCODE = [
    '; --- start G-code (paste your printer\'s own here if you have one) ---',
    'M140 S{first_layer_bed_temp} ; start heating bed',
    'M104 S{first_layer_nozzle_temp} ; start heating nozzle',
    'G28 ; home all axes',
    'M420 S1 ; enable saved bed mesh (if your firmware has one)',
    'M190 S{first_layer_bed_temp} ; wait for bed',
    'M109 S{first_layer_nozzle_temp} ; wait for nozzle',
    'G92 E0',
    'G1 Z2.0 F3000',
    'G1 X5 Y20 Z0.3 F5000',
    'G1 X5 Y180 Z0.3 F1500 E15 ; prime line 1',
    'G1 X5.4 Y180 Z0.3 F5000',
    'G1 X5.4 Y20 Z0.3 F1500 E30 ; prime line 2',
    'G92 E0',
    'G1 Z2.0 F3000'
  ].join('\n');

  const END_GCODE = [
    '; --- end G-code ---',
    'G91 ; relative',
    'G1 E-2 F2700 ; retract',
    'G1 Z10 F3000 ; lift',
    'G90 ; absolute',
    'G1 X0 Y{bed_y} F3000 ; present print',
    'M106 S0 ; fan off',
    'M104 S0 ; nozzle off',
    'M140 S0 ; bed off',
    'M84 X Y E ; motors off'
  ].join('\n');

  // type: num | bool | select | text
  // Levels for the "Thin print / hinge mode" slider. Each level is applied on top of the
  // first-layer settings and never makes them less protective than what you set yourself.
  const ANTI_SQUISH = [
    { name: 'Off', desc: 'Uses your First layer settings as they are.' },
    { name: 'Light', desc: 'Shrinks the first layer 0.15 mm, 97% flow, lines 5% further apart.',
      elephantFoot: 0.15, elephantFootLayers: 1, flow: 97, spacing: 105, width: 100, coolBed: false },
    { name: 'Medium', desc: 'Shrinks 0.20 mm fading over 2 layers, 94% flow, lines 10% apart, no extra-hot first-layer bed.',
      elephantFoot: 0.20, elephantFootLayers: 2, flow: 94, spacing: 110, width: 100, coolBed: true },
    { name: 'Strong', desc: 'Shrinks 0.30 mm fading over 3 layers, 90% flow, lines 15% apart, no extra-hot first-layer bed. For print-in-place hinges with tight gaps.',
      elephantFoot: 0.30, elephantFootLayers: 3, flow: 90, spacing: 115, width: 100, coolBed: true }
  ];

  const SCHEMA = [
    { id: 'quick', title: 'Quick settings', open: true, fields: [
      { key: 'antiSquish', label: 'Thin print / hinge mode', type: 'range', def: 0, min: 0, max: 3, step: 1,
        levels: ANTI_SQUISH.map(l => l.name),
        help: 'Stops the first layer from bulging out (elephant\'s foot), so hinge gaps stay open and thin parts like phone stands keep sharp bottom edges. Higher levels are stronger. Thin features are never shrunk away.' }
    ]},
    { id: 'quality', title: 'Quality', fields: [
      { key: 'layerHeight', label: 'Layer height', type: 'num', unit: 'mm', def: 0.2, min: 0.04, max: 0.6, step: 0.02 },
      { key: 'firstLayerHeight', label: 'First layer height', type: 'num', unit: 'mm', def: 0.2, min: 0.08, max: 0.6, step: 0.02 },
      { key: 'lineWidth', label: 'Line width', type: 'num', unit: 'mm', def: 0.42, min: 0.2, max: 1.2, step: 0.01 },
      { key: 'flowPct', label: 'Flow', type: 'num', unit: '%', def: 100, min: 50, max: 150, step: 1 }
    ]},
    { id: 'firstLayer', title: 'First layer & elephant\'s foot', fields: [
      { key: 'elephantFoot', label: 'Elephant\'s foot compensation', type: 'num', unit: 'mm', def: 0.15, min: 0, max: 1, step: 0.01,
        help: 'Shrinks the outline of the first layer inward by this much so the squished first layer ends up at the right size.' },
      { key: 'elephantFootLayers', label: 'Compensation fades over', type: 'num', unit: 'layers', def: 1, min: 1, max: 10, step: 1,
        help: '1 = first layer only. Higher values taper the compensation off gradually.' },
      { key: 'firstLayerSpacingPct', label: 'First layer line spacing', type: 'num', unit: '%', def: 100, min: 80, max: 200, step: 1,
        help: 'Spacing between the solid lines of the first layer. Above 100% leaves a little room for squish, which also fights elephant\'s foot.' },
      { key: 'firstLayerWidthPct', label: 'First layer line width', type: 'num', unit: '%', def: 110, min: 70, max: 200, step: 1 },
      { key: 'firstLayerFlowPct', label: 'First layer flow', type: 'num', unit: '%', def: 100, min: 50, max: 150, step: 1 },
      { key: 'firstLayerSpeed', label: 'First layer speed', type: 'num', unit: 'mm/s', def: 25, min: 5, max: 100, step: 1 },
      { key: 'firstLayerNozzleTemp', label: 'First layer nozzle temp', type: 'num', unit: '°C', def: 210, min: 150, max: 300, step: 1 },
      { key: 'firstLayerBedTemp', label: 'First layer bed temp', type: 'num', unit: '°C', def: 65, min: 0, max: 120, step: 1 },
      { key: 'zOffset', label: 'Z offset', type: 'num', unit: 'mm', def: 0, min: -1, max: 1, step: 0.01 }
    ]},
    { id: 'walls', title: 'Walls', fields: [
      { key: 'wallCount', label: 'Wall count', type: 'num', def: 3, min: 1, max: 20, step: 1 },
      { key: 'outerWallFirst', label: 'Print outer wall first', type: 'bool', def: false },
      { key: 'seam', label: 'Seam position', type: 'select', def: 'rear', options: [['rear', 'Aligned at back'], ['nearest', 'Shortest travel'], ['random', 'Random']] },
      { key: 'xyCompensation', label: 'Horizontal expansion (all layers)', type: 'num', unit: 'mm', def: 0, min: -1, max: 1, step: 0.01,
        help: 'Grows (positive) or shrinks (negative) every layer\'s outline. Holes shrink when this is positive.' }
    ]},
    { id: 'topbottom', title: 'Top / bottom', fields: [
      { key: 'topLayers', label: 'Top layers', type: 'num', def: 4, min: 0, max: 30, step: 1 },
      { key: 'bottomLayers', label: 'Bottom layers', type: 'num', def: 4, min: 0, max: 30, step: 1 },
      { key: 'ironing', label: 'Ironing (smooth top surfaces)', type: 'bool', def: false },
      { key: 'ironingSpacing', label: 'Ironing line spacing', type: 'num', unit: 'mm', def: 0.1, min: 0.05, max: 1, step: 0.01 },
      { key: 'ironingFlow', label: 'Ironing flow', type: 'num', unit: '%', def: 10, min: 0, max: 50, step: 1 },
      { key: 'ironingSpeed', label: 'Ironing speed', type: 'num', unit: 'mm/s', def: 20, min: 5, max: 100, step: 1 }
    ]},
    { id: 'infill', title: 'Infill', fields: [
      { key: 'infillDensity', label: 'Infill density', type: 'num', unit: '%', def: 20, min: 0, max: 100, step: 1 },
      { key: 'infillPattern', label: 'Infill pattern', type: 'select', def: 'grid', options: [['lines', 'Lines'], ['grid', 'Grid'], ['triangles', 'Triangles']] },
      { key: 'infillOverlap', label: 'Infill / wall overlap', type: 'num', unit: '%', def: 15, min: 0, max: 50, step: 1 }
    ]},
    { id: 'speed', title: 'Speed', fields: [
      { key: 'outerWallSpeed', label: 'Outer wall', type: 'num', unit: 'mm/s', def: 40, min: 5, max: 300, step: 1 },
      { key: 'innerWallSpeed', label: 'Inner walls', type: 'num', unit: 'mm/s', def: 60, min: 5, max: 300, step: 1 },
      { key: 'skinSpeed', label: 'Top / bottom', type: 'num', unit: 'mm/s', def: 50, min: 5, max: 300, step: 1 },
      { key: 'infillSpeed', label: 'Infill', type: 'num', unit: 'mm/s', def: 80, min: 5, max: 300, step: 1 },
      { key: 'supportSpeed', label: 'Support', type: 'num', unit: 'mm/s', def: 50, min: 5, max: 300, step: 1 },
      { key: 'travelSpeed', label: 'Travel', type: 'num', unit: 'mm/s', def: 150, min: 20, max: 500, step: 1 },
      { key: 'minLayerTime', label: 'Minimum layer time', type: 'num', unit: 's', def: 8, min: 0, max: 60, step: 1 },
      { key: 'minSpeed', label: 'Minimum speed when slowing down', type: 'num', unit: 'mm/s', def: 10, min: 1, max: 50, step: 1 }
    ]},
    { id: 'temp', title: 'Temperature & cooling', fields: [
      { key: 'nozzleTemp', label: 'Nozzle temp', type: 'num', unit: '°C', def: 205, min: 150, max: 300, step: 1 },
      { key: 'bedTemp', label: 'Bed temp', type: 'num', unit: '°C', def: 60, min: 0, max: 120, step: 1 },
      { key: 'fanSpeed', label: 'Fan speed', type: 'num', unit: '%', def: 100, min: 0, max: 100, step: 1 },
      { key: 'fanFullLayer', label: 'Fan reaches full speed at layer', type: 'num', def: 3, min: 1, max: 20, step: 1 }
    ]},
    { id: 'retract', title: 'Retraction', fields: [
      { key: 'retractEnable', label: 'Enable retraction', type: 'bool', def: true },
      { key: 'retractLength', label: 'Retraction distance', type: 'num', unit: 'mm', def: 0.8, min: 0, max: 10, step: 0.1 },
      { key: 'retractSpeed', label: 'Retraction speed', type: 'num', unit: 'mm/s', def: 40, min: 5, max: 100, step: 1 },
      { key: 'retractMinTravel', label: 'Minimum travel for retraction', type: 'num', unit: 'mm', def: 1.5, min: 0, max: 20, step: 0.1 },
      { key: 'zHop', label: 'Z hop when retracted', type: 'num', unit: 'mm', def: 0, min: 0, max: 5, step: 0.1 }
    ]},
    { id: 'support', title: 'Tree supports', fields: [
      { key: 'supportEnable', label: 'Generate tree supports', type: 'bool', def: false },
      { key: 'supportBuildplateOnly', label: 'Touching build plate only', type: 'bool', def: true,
        help: 'When on, branches that cannot reach the bed are removed instead of resting on the model.' },
      { key: 'overhangAngle', label: 'Overhang angle', type: 'num', unit: '°', def: 55, min: 0, max: 89, step: 1,
        help: 'Surfaces tilted further than this from vertical get supported. Lower = more support.' },
      { key: 'supportZDistance', label: 'Top gap (Z distance)', type: 'num', unit: 'mm', def: 0.2, min: 0, max: 2, step: 0.02 },
      { key: 'supportXYDistance', label: 'Gap from model sides', type: 'num', unit: 'mm', def: 0.8, min: 0.1, max: 5, step: 0.1 },
      { key: 'treeBranchAngle', label: 'Branch angle', type: 'num', unit: '°', def: 40, min: 5, max: 75, step: 1,
        help: 'How steeply branches may lean. Higher lets branches travel further to merge or avoid the model.' },
      { key: 'treeTipDiameter', label: 'Tip diameter', type: 'num', unit: 'mm', def: 0.8, min: 0.2, max: 5, step: 0.1 },
      { key: 'treeBranchDiameter', label: 'Branch diameter', type: 'num', unit: 'mm', def: 4, min: 1, max: 20, step: 0.5 },
      { key: 'treeDiameterAngle', label: 'Trunk thickening angle', type: 'num', unit: '°', def: 5, min: 0, max: 15, step: 0.5 },
      { key: 'treeTipSpacing', label: 'Tip spacing', type: 'num', unit: 'mm', def: 2, min: 0.6, max: 10, step: 0.1,
        help: 'Distance between support tips under an overhang. Smaller = better overhang surface, more support.' },
      { key: 'treeWalls', label: 'Branch walls', type: 'num', def: 1, min: 1, max: 4, step: 1 }
    ]},
    { id: 'adhesion', title: 'Bed adhesion', fields: [
      { key: 'adhesion', label: 'Type', type: 'select', def: 'skirt', options: [['skirt', 'Skirt'], ['brim', 'Brim'], ['none', 'None']] },
      { key: 'skirtLines', label: 'Skirt lines', type: 'num', def: 2, min: 1, max: 20, step: 1 },
      { key: 'skirtDistance', label: 'Skirt distance', type: 'num', unit: 'mm', def: 4, min: 0.5, max: 30, step: 0.5 },
      { key: 'brimWidth', label: 'Brim width', type: 'num', unit: 'mm', def: 6, min: 1, max: 30, step: 0.5 }
    ]},
    { id: 'special', title: 'Special modes', fields: [
      { key: 'vase', label: 'Spiral vase mode', type: 'bool', def: false,
        help: 'Prints the bottom layers, then a single continuous outer wall with Z rising smoothly. No top, no infill.' }
    ]},
    { id: 'printer', title: 'Printer', fields: [
      { key: 'bedX', label: 'Bed width (X)', type: 'num', unit: 'mm', def: 225, min: 50, max: 1000, step: 1 },
      { key: 'bedY', label: 'Bed depth (Y)', type: 'num', unit: 'mm', def: 225, min: 50, max: 1000, step: 1 },
      { key: 'bedZ', label: 'Max height (Z)', type: 'num', unit: 'mm', def: 280, min: 50, max: 1000, step: 1 },
      { key: 'nozzleDiameter', label: 'Nozzle diameter', type: 'num', unit: 'mm', def: 0.4, min: 0.1, max: 2, step: 0.05 },
      { key: 'filamentDiameter', label: 'Filament diameter', type: 'num', unit: 'mm', def: 1.75, min: 1, max: 3, step: 0.01 },
      { key: 'filamentDensity', label: 'Filament density', type: 'num', unit: 'g/cm³', def: 1.24, min: 0.5, max: 3, step: 0.01 },
      { key: 'filamentCostPerKg', label: 'Filament cost per kg', type: 'num', unit: '$', def: 20, min: 0, max: 500, step: 0.5 },
      { key: 'startGcode', label: 'Start G-code', type: 'text', def: START_GCODE,
        help: 'Placeholders: {first_layer_nozzle_temp} {first_layer_bed_temp} {nozzle_temp} {bed_temp} {bed_x} {bed_y}' },
      { key: 'endGcode', label: 'End G-code', type: 'text', def: END_GCODE }
    ]}
  ];

  function defaults() {
    const d = {};
    for (const sec of SCHEMA) for (const f of sec.fields) d[f.key] = f.def;
    return d;
  }

  // Returns a copy of the settings with the hinge-mode level folded in.
  function effective(s) {
    const lv = ANTI_SQUISH[Math.max(0, Math.min(3, Math.round(s.antiSquish || 0)))];
    if (!lv || !lv.elephantFoot) return s;
    const e = Object.assign({}, s);
    e.elephantFoot = Math.max(s.elephantFoot, lv.elephantFoot);
    e.elephantFootLayers = Math.max(s.elephantFootLayers, lv.elephantFootLayers);
    e.firstLayerFlowPct = Math.min(s.firstLayerFlowPct, lv.flow);
    e.firstLayerSpacingPct = Math.max(s.firstLayerSpacingPct, lv.spacing);
    e.firstLayerWidthPct = Math.min(s.firstLayerWidthPct, lv.width);
    if (lv.coolBed) e.firstLayerBedTemp = Math.min(s.firstLayerBedTemp, s.bedTemp);
    return e;
  }

  const api = { SCHEMA, defaults, effective, ANTI_SQUISH };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PSSettings = api;
})(typeof self !== 'undefined' ? self : this);
