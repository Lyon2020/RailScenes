(() => {
  "use strict";

  const canvas = document.getElementById("visitor-globe");
  const panel = canvas.closest(".globe-panel");
  const section = canvas.closest(".visitor-stats");
  const spin = document.getElementById("globe-spin");
  const picker = document.getElementById("globe-country");
  const context = canvas.getContext("2d");
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const rad = Math.PI / 180;
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  const format = n => n.toLocaleString("en-US");
  const tally = n => format(n) + (n === 1 ? " visitor" : " visitors");

  let countries = [], selected, updated = 0;
  let lon = 86, lat = 21, visible = false, initialized = false;
  let spinning = !reduced.matches, texture, sphere, lastFrame = 0, frame = 0;
  let width, height, radius, centerX, centerY, density, sky;
  let pointer, shownMarkers = [];

  function applyCounts(data) {
    const stamp = Date.parse(data.updatedAt);
    const rows = data.countries;
    if (!Number.isFinite(stamp) || stamp <= updated || !Array.isArray(rows) || !rows.length ||
        !rows.every(p => typeof p.name === "string" && Number.isInteger(p.visitors) &&
          p.visitors > 0 && Number.isFinite(p.lat) && Math.abs(p.lat) <= 90 &&
          Number.isFinite(p.lon) && Math.abs(p.lon) <= 180)) return;
    const first = !countries.length;
    updated = stamp;
    countries = rows;
    selected = rows.find(p => p.name === selected?.name) || rows[0];
    picker.replaceChildren(...rows.map(p => new Option(p.name + " · " + tally(p.visitors), p.name)));
    picker.value = selected.name;
    section.querySelector("#globe-visitors").textContent = format(rows.reduce((n, p) => n + p.visitors, 0));
    section.querySelector("#globe-countries").textContent = format(rows.length);
    section.querySelector(".globe-totals").hidden = false;
    section.querySelector("#globe-updated").textContent = "Country counts updated " +
      new Intl.DateTimeFormat("en-GB", {day:"numeric", month:"short", year:"numeric", timeZone:"UTC"}).format(stamp);
    section.querySelector(".globe-location").hidden = !texture;
    if (first && !pointer) {
      lon = selected.lon - 16;
      lat = clamp(selected.lat - 9, -70, 70);
    }
    redraw();
  }

  async function readCounts(url, headers) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const response = await fetch(url, {signal: controller.signal, headers, credentials:"omit"});
      if (!response.ok) throw new Error("Country totals unavailable");
      applyCounts(await response.json());
    } finally { clearTimeout(timer); }
  }

  function loadCounts() {
    readCounts("data/visitor-globe.json").catch(() => {});
    readCounts("https://raw.githubusercontent.com/Lyon2020/RailScenes/visitor-data/data/visitor-globe.json")
      .catch(() => readCounts("https://api.github.com/repos/Lyon2020/RailScenes/contents/data/visitor-globe.json?ref=visitor-data",
        {Accept:"application/vnd.github.raw+json"})).catch(() => {});
  }

  function readTexture(img) {
    const sheet = document.createElement("canvas");
    sheet.width = img.naturalWidth;
    sheet.height = img.naturalHeight;
    const brush = sheet.getContext("2d", {willReadFrequently:true});
    brush.drawImage(img, 0, 0);
    return {width:sheet.width, height:sheet.height, pixels:brush.getImageData(0,0,sheet.width,sheet.height).data};
  }

  // Orthographic camera looking at a unit sphere. Cache its inverse projection:
  // an east-west turn then only shifts texture longitude, even on a phone without WebGL.
  function projectSurface(size, pitch) {
    const surface = document.createElement("canvas");
    surface.width = surface.height = size;
    const brush = surface.getContext("2d");
    const pixels = brush.createImageData(size, size);
    const n = size * size;
    const u = new Float32Array(n), row = new Uint32Array(n), light = new Float32Array(n);
    const haze = new Uint8Array(n), spans = new Uint16Array(size * 2);
    const sin = Math.sin(pitch * rad), cos = Math.cos(pitch * rad);
    const r = (size - 2) / 2;
    for (let j = 0; j < size; j++) {
      const y = (size / 2 - j - 0.5) / r;
      const half = Math.sqrt(Math.max(0, 1 - y*y)) * r;
      const start = Math.ceil(size / 2 - half - 0.5);
      const end = Math.ceil(size / 2 + half - 0.5);
      spans[j*2] = start;
      spans[j*2+1] = end;
      for (let i = start; i < end; i++) {
        const k = j*size+i, x = (i + 0.5 - size/2) / r;
        const z = Math.sqrt(Math.max(0, 1 - x*x - y*y));
        u[k] = (0.5 + Math.atan2(x, cos*z - sin*y) / (Math.PI*2)) * texture.width;
        const v = 0.5 - Math.asin(clamp(cos*y + sin*z, -1, 1)) / Math.PI;
        row[k] = Math.min(texture.height-1, Math.floor(v * texture.height)) * texture.width;
        const diffuse = Math.max(0, -0.51*x + 0.44*y + 0.74*z);
        light[k] = 0.37 + 0.79*diffuse;
        haze[k] = Math.round(76 * Math.pow(1-z, 2.7));
        pixels.data[k*4+3] = clamp((1-Math.sqrt(x*x+y*y))*r + 0.5, 0, 1)*255;
      }
    }
    return {surface,brush,pixels,u,row,light,haze,spans,pitch,size};
  }

  function paintEarth() {
    const size = Math.min(540, Math.max(120, Math.round(radius * 2 * density)));
    if (!sphere || sphere.size !== size || sphere.pitch !== lat) sphere = projectSurface(size, lat);
    const {u,row,light,haze,spans,pixels} = sphere;
    const dest = pixels.data, src = texture.pixels, tw = texture.width;
    const offset = ((lon/360 % 1 + 1) % 1) * tw;
    for (let j = 0; j < size; j++) {
      const end = j*size + spans[j*2+1];
      for (let k = j*size + spans[j*2]; k < end; k++) {
        let tx = u[k] + offset;
        if (tx >= tw) tx -= tw;
        const ix = Math.floor(tx), f = tx - ix;
        const a = (row[k]+ix)*4, b = ix+1 === tw ? row[k]*4 : a+4;
        const d = k*4, shade = light[k], rim = haze[k];
        dest[d]   = (src[a]   + f*(src[b]   - src[a]))   * shade + 0.37*rim;
        dest[d+1] = (src[a+1] + f*(src[b+1] - src[a+1])) * shade + 0.78*rim;
        dest[d+2] = (src[a+2] + f*(src[b+2] - src[a+2])) * shade + 1.08*rim;
      }
    }
    sphere.brush.putImageData(pixels, 0, 0);
    context.drawImage(sphere.surface,centerX-radius,centerY-radius,radius*2,radius*2);
  }

  function makeSky() {
    const layer = document.createElement("canvas");
    layer.width = canvas.width;
    layer.height = canvas.height;
    const ctx = layer.getContext("2d");
    ctx.scale(density, density);
    // Fixed background stars stay still as the globe turns.
    let seed = 709;
    const random = () => ((seed = (1664525*seed + 1013904223) >>> 0) / 4294967296);
    for (let i=0; i<Math.round(width*height/1800); i++) {
      const x=random()*width, y=random()*height, r=0.3+random()*0.65;
      ctx.fillStyle = "rgba(207,228,241,"+(0.16+random()*0.4)+")";
      ctx.beginPath(); ctx.arc(x,y,r,0,2*Math.PI); ctx.fill();
    }
    const halo = ctx.createRadialGradient(centerX,centerY,radius*.93,centerX,centerY,radius*1.16);
    halo.addColorStop(0,"rgba(106,196,255,.5)");
    halo.addColorStop(.28,"rgba(103,189,246,.38)");
    halo.addColorStop(.45,"rgba(55,141,217,.14)");
    halo.addColorStop(1,"rgba(34,112,205,0)");
    ctx.fillStyle=halo; ctx.fillRect(0,0,width,height);
    return layer;
  }

  function drawMarkers(time) {
    const sin = Math.sin(lat*rad), cos = Math.cos(lat*rad);
    const pulse = spinning && !reduced.matches ? (time % 2300)/2300 : 0.38;
    shownMarkers = [];
    for (const place of countries) {
      const phi = place.lat*rad, lambda = (place.lon-lon)*rad;
      const ahead = Math.cos(phi)*Math.cos(lambda);
      const z = cos*ahead + sin*Math.sin(phi);
      if (z < 0.07) continue;
      const x = centerX + radius*Math.cos(phi)*Math.sin(lambda);
      const y = centerY - radius*(cos*Math.sin(phi) - sin*ahead);
      const opacity = Math.min(1,z*5);
      context.globalAlpha = opacity;
      context.beginPath(); context.arc(x,y,5+6*pulse,0,Math.PI*2);
      context.strokeStyle = "rgba(255,219,125,"+(.80-.65*pulse)+")"; context.lineWidth=1.3; context.stroke();
      context.beginPath(); context.arc(x,y,3.3,0,Math.PI*2);
      context.fillStyle="#ffdc78"; context.fill(); context.strokeStyle="#513d1a"; context.lineWidth=1.1; context.stroke();
      shownMarkers.push({x,y,place,z});
    }
    context.globalAlpha=1;
    const active = shownMarkers.find(m => m.place === selected && m.z > .23);
    if (!active) return;
    context.font = "600 12px system-ui, sans-serif";
    const label = active.place.name + " · " + format(active.place.visitors);
    const boxW = Math.min(width-12, context.measureText(label).width+16), boxH=23;
    const left=clamp(active.x+11,6,width-boxW-6), top=clamp(active.y-boxH-5,4,height-boxH-4);
    context.fillStyle="rgba(8,28,36,.89)";
    context.beginPath(); context.roundRect(left,top,boxW,boxH,4); context.fill();
    context.fillStyle="#fff0cb"; context.textBaseline="middle"; context.fillText(label,left+8,top+boxH/2,boxW-16);
  }

  function redraw(time = performance.now()) {
    if (!visible || !texture || !width) return;
    context.clearRect(0,0,width,height);
    context.drawImage(sky,0,0,width,height);
    paintEarth();
    drawMarkers(time);
  }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    width = rect.width; height = rect.height;
    density = Math.min(2,window.devicePixelRatio || 1);
    canvas.width = Math.round(width*density); canvas.height = Math.round(height*density);
    context.setTransform(density,0,0,density,0,0);
    centerX=width/2; centerY=height/2;
    radius=Math.min(width*.408,height*.431);
    sky=makeSky(); redraw();
  }

  function tick(time) {
    frame=0;
    if (!visible || document.hidden || !texture || !spinning || pointer) return;
    if (!lastFrame || time-lastFrame >= 1000/30) {
      lon = (lon + Math.min(time-(lastFrame||time),100)*.0045) % 360;
      lastFrame=time; redraw(time);
    }
    frame=requestAnimationFrame(tick);
  }
  function animate() {
    cancelAnimationFrame(frame); lastFrame=0;
    if (visible && !document.hidden && texture && spinning && !pointer) frame=requestAnimationFrame(tick);
  }
  function setSpinning(value) {
    spinning = value;
    spin.textContent = value ? "Pause rotation" : "Resume rotation";
    redraw(); animate();
  }
  function focusCountry(country) {
    if (!country) return;
    selected=country; picker.value=country.name;
    lon=country.lon-6; lat=clamp(country.lat-3,-85,85);
    setSpinning(false);
  }

  spin.addEventListener("click",() => setSpinning(!spinning));
  picker.addEventListener("change",() => focusCountry(countries.find(p => p.name === picker.value)));
  canvas.addEventListener("keydown",event => {
    const move = {ArrowLeft:[-12,0],ArrowRight:[12,0],ArrowUp:[0,8],ArrowDown:[0,-8]}[event.key];
    if (!move || !texture) return;
    event.preventDefault(); lon+=move[0]; lat=clamp(lat+move[1],-85,85); setSpinning(false);
  });
  canvas.addEventListener("pointerdown",event => {
    if (!texture || !event.isPrimary || event.button !== 0) return;
    pointer={id:event.pointerId,x:event.clientX,y:event.clientY,lon,lat,dragged:false};
    canvas.setPointerCapture(event.pointerId); animate();
  });
  canvas.addEventListener("pointermove",event => {
    if (!pointer || pointer.id !== event.pointerId) return;
    const dx=event.clientX-pointer.x, dy=event.clientY-pointer.y;
    if (!pointer.dragged && Math.hypot(dx,dy)<4) return;
    if (!pointer.dragged) {pointer.dragged=true; setSpinning(false);}
    lon=pointer.lon-dx*55/radius;
    lat=clamp(pointer.lat+dy*55/radius,-85,85); redraw();
  });
  function release(event) {
    if (!pointer || pointer.id !== event.pointerId) return;
    if (!pointer.dragged && event.type==="pointerup") {
      const rect=canvas.getBoundingClientRect(), x=event.clientX-rect.left, y=event.clientY-rect.top;
      let nearest, distance=16;
      for(const marker of shownMarkers) {
        const d=Math.hypot(marker.x-x,marker.y-y);
        if(d<distance) {nearest=marker; distance=d;}
      }
      if(nearest) focusCountry(nearest.place);
    }
    pointer=null; animate();
  }
  canvas.addEventListener("pointerup",release);
  canvas.addEventListener("pointercancel",release);
  canvas.addEventListener("lostpointercapture",release);
  reduced.addEventListener("change",() => setSpinning(!reduced.matches));
  document.addEventListener("visibilitychange",animate);

  function start() {
    initialized=true;
    loadCounts();
    const fallback=() => { document.getElementById("globe-fallback").hidden=false; };
    if (!context) {fallback(); return;}
    const img = new Image();
    img.onload = () => {
      try { texture=readTexture(img); }
      catch {fallback(); return;}
      resize(); new ResizeObserver(resize).observe(canvas);
      spin.hidden=false;
      section.querySelector(".globe-location").hidden=!countries.length;
      setSpinning(!reduced.matches);
    };
    img.onerror=fallback;
    img.src="assets/globe/blue-marble.webp";
  }
  new IntersectionObserver(entries => {
    visible=entries[0].isIntersecting;
    if (visible && !initialized) start();
    if (visible) redraw();
    animate();
  },{rootMargin:"140px"}).observe(panel);
})();
