/**
 * Injected SVG annotation and cursor overlay for spec2hw video capture.
 * Exposes window.__tut to dynamically anchor vector highlights to runtime element bounding boxes.
 */
(() => {
  if (window.__tut) return;

  function ensureSvg() {
    let svg = document.getElementById("__tut_svg__");
    if (!svg) {
      svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.id = "__tut_svg__";
      svg.setAttribute("style", "position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483647;");
      
      const defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
      defs.innerHTML = `
        <filter id="__tut_shadow__" x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow dx="0" dy="2" stdDeviation="3" flood-color="#000000" flood-opacity="0.8"/>
        </filter>
        <marker id="__tut_arrowhead__" markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto">
          <polygon points="0 0, 10 3.5, 0 7" fill="#00E5FF"/>
        </marker>
      `;
      svg.appendChild(defs);
      document.body.appendChild(svg);
    }
    return svg;
  }

  window.__tut = {
    clear() {
      const svg = document.getElementById("__tut_svg__");
      if (svg) {
        const defs = svg.querySelector("defs");
        svg.innerHTML = "";
        if (defs) svg.appendChild(defs);
      }
    },

    drawRectBox(box, options = {}) {
      if (!box) return false;
      const svg = ensureSvg();
      const pad = options.padding || 8;
      const color = options.color || "#00E5FF";

      const x = box.x - pad;
      const y = box.y - pad;
      const w = box.width + pad * 2;
      const h = box.height + pad * 2;

      const rElem = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      rElem.setAttribute("x", x);
      rElem.setAttribute("y", y);
      rElem.setAttribute("width", w);
      rElem.setAttribute("height", h);
      rElem.setAttribute("rx", "8");
      rElem.setAttribute("fill", "none");
      rElem.setAttribute("stroke", color);
      rElem.setAttribute("stroke-width", "3.5");
      rElem.setAttribute("filter", "url(#__tut_shadow__)");
      svg.appendChild(rElem);

      if (options.label) {
        const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
        const textW = Math.max(80, options.label.length * 8 + 20);
        let badgeY = y - 26;
        let badgeX = x;

        if (badgeY < 10 || options.label_position === "bottom") {
          badgeY = y + h + 8;
        }
        if (options.label_position === "right") {
          badgeX = x + w + 10;
          badgeY = y + (h - 24) / 2;
        }

        const badgeRect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
        badgeRect.setAttribute("x", badgeX);
        badgeRect.setAttribute("y", badgeY);
        badgeRect.setAttribute("width", textW);
        badgeRect.setAttribute("height", "24");
        badgeRect.setAttribute("rx", "12");
        badgeRect.setAttribute("fill", color);
        badgeRect.setAttribute("filter", "url(#__tut_shadow__)");

        const text = document.createElementNS("http://www.w3.org/2000/svg", "text");
        text.setAttribute("x", badgeX + textW / 2);
        text.setAttribute("y", badgeY + 16);
        text.setAttribute("text-anchor", "middle");
        text.setAttribute("fill", "#000000");
        text.setAttribute("font-family", "system-ui, -apple-system, sans-serif");
        text.setAttribute("font-size", "12px");
        text.setAttribute("font-weight", "bold");
        text.textContent = options.label;

        g.appendChild(badgeRect);
        g.appendChild(text);
        svg.appendChild(g);
      }
      return true;
    },

    drawCircleBox(box, options = {}) {
      if (!box) return false;
      const svg = ensureSvg();
      const pad = options.padding || 10;
      const color = options.color || "#00E5FF";

      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;
      const rx = box.width / 2 + pad;
      const ry = box.height / 2 + pad;

      const circle = document.createElementNS("http://www.w3.org/2000/svg", "ellipse");
      circle.setAttribute("cx", cx);
      circle.setAttribute("cy", cy);
      circle.setAttribute("rx", rx);
      circle.setAttribute("ry", ry);
      circle.setAttribute("fill", "none");
      circle.setAttribute("stroke", color);
      circle.setAttribute("stroke-width", "3.5");
      circle.setAttribute("filter", "url(#__tut_shadow__)");
      svg.appendChild(circle);
      return true;
    },

    drawSpotlightBox(box, options = {}) {
      if (!box) return false;
      const svg = ensureSvg();
      const pad = options.padding || 12;
      const opacity = options.dim_opacity !== undefined ? options.dim_opacity : 0.50;
      const color = options.color || "#00E5FF";

      const maskId = `__tut_spotlight_${Date.now()}__`;
      const mask = document.createElementNS("http://www.w3.org/2000/svg", "mask");
      mask.id = maskId;

      const whiteBg = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      whiteBg.setAttribute("width", "100%");
      whiteBg.setAttribute("height", "100%");
      whiteBg.setAttribute("fill", "white");

      const cutout = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      cutout.setAttribute("x", box.x - pad);
      cutout.setAttribute("y", box.y - pad);
      cutout.setAttribute("width", box.width + pad * 2);
      cutout.setAttribute("height", box.height + pad * 2);
      cutout.setAttribute("rx", "12");
      cutout.setAttribute("fill", "black");

      mask.appendChild(whiteBg);
      mask.appendChild(cutout);
      svg.querySelector("defs").appendChild(mask);

      const dim = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      dim.setAttribute("width", "100%");
      dim.setAttribute("height", "100%");
      dim.setAttribute("fill", `rgba(0, 0, 0, ${opacity})`);
      dim.setAttribute("mask", `url(#${maskId})`);
      svg.appendChild(dim);

      // Distinct illuminated accent border around spotlight area
      const border = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      border.setAttribute("x", box.x - pad);
      border.setAttribute("y", box.y - pad);
      border.setAttribute("width", box.width + pad * 2);
      border.setAttribute("height", box.height + pad * 2);
      border.setAttribute("rx", "12");
      border.setAttribute("fill", "none");
      border.setAttribute("stroke", color);
      border.setAttribute("stroke-width", "2.5");
      border.setAttribute("filter", "url(#__tut_shadow__)");
      svg.appendChild(border);
      return true;
    },

    drawArrowBox(fromOffset, toBox, options = {}) {
      if (!toBox) return false;
      const svg = ensureSvg();
      const color = options.color || "#00E5FF";

      const toX = toBox.x + toBox.width / 2;
      const toY = toBox.y + toBox.height / 2;
      const [dx, dy] = fromOffset || [-100, -60];
      const fromX = toX + dx;
      const fromY = toY + dy;

      const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
      line.setAttribute("x1", fromX);
      line.setAttribute("y1", fromY);
      line.setAttribute("x2", toX);
      line.setAttribute("y2", toY);
      line.setAttribute("stroke", color);
      line.setAttribute("stroke-width", "4");
      line.setAttribute("marker-end", "url(#__tut_arrowhead__)");
      line.setAttribute("filter", "url(#__tut_shadow__)");
      svg.appendChild(line);
      return true;
    }
  };
})();
