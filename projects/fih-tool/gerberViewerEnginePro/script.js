console.clear();
console.log("Create: 17/09/2026. By HiepDz");
console.log("Update: 20/12/2026. By HiepDz");
////////////////////////////////////////////////////////////////////////////////////////////////////
// Login
document.querySelector("#login form").addEventListener("submit", function(e) {
	e.preventDefault();
	const user = document.getElementById("username").value.toLowerCase().trim();
	const pass = document.getElementById("password").value.toLowerCase().trim();
	const encoder = `${user}:${pass}`;
	if (encoder === window.atob("aGllcDpucGk=") || encoder === window.atob("MTox")) {
		document.getElementById("login").style.display = "none";
	} else {
		alert("Sai username hoặc password!");
	}
});
document.getElementById("openCad").addEventListener("click", function(e) {
	e.preventDefault();
	document.getElementById("formatCad").classList.add("is-open");
});
document.getElementById("closeBox").addEventListener("click", function(e) {
	e.preventDefault();
	document.getElementById("formatCad").classList.remove("is-open");
});
const UNITS = {
	mm: {
		scale: 1.0,
		decimals: 4,
		label: "mm"
	},
	cm: {
		scale: 0.1,
		decimals: 4,
		label: "cm"
	},
	inch: {
		scale: 1 / 25.4,
		decimals: 5,
		label: "in"
	},
	mils: {
		scale: 1000 / 25.4,
		decimals: 2,
		label: "mil"
	},
	micron: {
		scale: 1000.0,
		decimals: 2,
		label: "µm"
	}
};
let currentUnit = "mm";
const SCREEN_PHYSICAL_PX_PER_MM = 96 / 25.4;
const PRESET_COLORS = ["#40bf6a", "#e6c419", "#d94426", "#cc3380", "#6a40bf"];
let layers = [];
let activeTool = "MOVE"; // "MOVE", "SELECT_POINT", "SELECT_AREA", "MEASURE"
let zoom = SCREEN_PHYSICAL_PX_PER_MM;
let panX = 0, panY = 0;
let pinnedPoint = null;
let measureStart = null, measureEnd = null;
let isBoxSelecting = false;
let boxStartWorld = null, boxEndWorld = null;
let selectedGeometries = [];
let calculatedCentroid = null;
let currentSelectedBounds = null;
let isDragging = false;
let dragStartX = 0, dragStartY = 0;
let mouseWorld = { x: 0, y: 0 };
// TRẠNG THÁI CAD & ALIGNMENT
const CAD_FIELD_LABELS = {
	ref: "Ref *",
	posX: "Pos X *",
	posY: "Pos Y *",
	posR: "Rotation *",
	null: "Null"
};
let rawCadRows = [];
let pendingCadFileName = "";
let cadColumnMappings = [];
let cadFileName = "";
let cadPoints = []; // [{ id, ref, x, y, rot }]
let cadColor = "#ff9933";
let cadVisible = true;
let cadSearchQuery = "";
let selectedGbrPoint = null; // { x, y }
let selectedCadPoint = null; // { x, y, ref }
let showAlignLine = false;
let carrierRect = null; // { width, height } (mm), gốc tại (0, 0)
// PARSER FILE CAD (.TXT / .CSV)
function detectDelimiter(text) {
	const sampleLines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter(l => l.trim().length > 0).slice(0, 5);
	const candidates = ["\t", ",", ";"];
	let bestDelim = ",";
	let bestScore = -1;
	for (const delim of candidates) {
		const counts = sampleLines.map(line => line.split(delim).length - 1);
		const total = counts.reduce((a, b) => a + b, 0);
		if (total > bestScore) {
			bestScore = total;
			bestDelim = delim;
		}
	}
	return bestDelim;
}
function parseDelimitedLine(line, delimiter) {
	const result = [];
	let current = "";
	let inQuotes = false;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (ch === '"') {
			if (inQuotes && line[i + 1] === '"') {
				current += '"';
				i++;
			} else {
				inQuotes = !inQuotes;
			}
		} else if (ch === delimiter && !inQuotes) {
			result.push(current.trim());
			current = "";
		} else {
			current += ch;
		}
	}
	result.push(current.trim());
	return result;
}
function parseDelimitedText(text) {
	const clean = text.replace(/^\uFEFF/, "");
	const delimiter = detectDelimiter(clean);
	const lines = clean.split(/\r?\n/).filter(l => l.trim().length > 0);
	return lines.map(line => parseDelimitedLine(line, delimiter));
}
function guessCadColumnMappings(headerRow, colCount) {
	const mappings = new Array(colCount).fill("null");
	const used = new Set();
	if (!headerRow || headerRow.length === 0) return mappings;
	for (let i = 0; i < colCount; i++) {
		const h = (headerRow[i] || "").toLowerCase().trim().replace(/[\s._()-]+/g, "");
		if (!used.has("ref") && /^(ref|refdes|designator|comp|component|partref)$/.test(h)) {
			mappings[i] = "ref";
			used.add("ref");
		} else if (!used.has("posX") && /^(posx|midx|x|coordx|locationx|xmm)$/.test(h)) {
			mappings[i] = "posX";
			used.add("posX");
		} else if (!used.has("posY") && /^(posy|midy|y|coordy|locationy|ymm)$/.test(h)) {
			mappings[i] = "posY";
			used.add("posY");
		} else if (!used.has("posR") && /^(rotation|rot|angle|posr|r|theta|orient)$/.test(h)) {
			mappings[i] = "posR";
			used.add("posR");
		}
	}
	return mappings;
}
function escapeHtml(str) {
	return String(str ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}
// PARSER GERBER (RS-274X PARSER ENGINE)
class GerberParser {
	static parse(text, fileName) {
		let unitScale = 1.0;
		let zeroSuppression = "L"; // L: Leading zero omitted, T: Trailing zero omitted
		let coordMode = "A"; // A: Absolute, I: Incremental
		let intX = 2, decX = 4, intY = 2, decY = 4;
		if (/%MOIN\*%/i.test(text)) unitScale = 25.4;
		else if (/%MOMM\*%/i.test(text)) unitScale = 1.0;
		const fsMatch = text.match(/%FS([LT])?([AI])?X(\d)(\d)Y(\d)(\d)\*%/i);
		if (fsMatch) {
			if (fsMatch[1]) zeroSuppression = fsMatch[1].toUpperCase();
			if (fsMatch[2]) coordMode = fsMatch[2].toUpperCase();
			intX = parseInt(fsMatch[3], 10);
			decX = parseInt(fsMatch[4], 10);
			intY = parseInt(fsMatch[5], 10);
			decY = parseInt(fsMatch[6], 10);
		}
		const macros = {};
		const amRegex = /%AM([A-Za-z0-9_]+)\*([\s\S]*?)%/g;
		let amMatch;
		while ((amMatch = amRegex.exec(text)) !== null) {
			const macroName = amMatch[1];
			const body = amMatch[2];
			const primitives = GerberParser.parseMacroBody(body, unitScale);
			macros[macroName] = primitives;
			if (macroName.startsWith("D")) macros[macroName.substring(1)] = primitives;
			else macros["D" + macroName] = primitives;
		}
		const apertures = {};
		const addRegex = /%ADD(\d+)([A-Za-z0-9_]+)(?:,([^%*]+))?\*%/g;
		let addMatch;
		while ((addMatch = addRegex.exec(text)) !== null) {
			const id = "D" + parseInt(addMatch[1], 10);
			const typeOrMacro = addMatch[2].toUpperCase();
			const paramStr = addMatch[3];
			if (["C", "R", "O", "P"].includes(typeOrMacro)) {
				const dimsRaw = paramStr ? paramStr.split("X").map(v => parseFloat(v)) : [0.1];
				let dims = [];
				if (typeOrMacro === "C") {
					dims = [dimsRaw[0] * unitScale];
				} else if (typeOrMacro === "R" || typeOrMacro === "O") {
					dims = [dimsRaw[0] * unitScale, (dimsRaw[1] || dimsRaw[0]) * unitScale];
				} else if (typeOrMacro === "P") {
					dims = [dimsRaw[0] * unitScale, dimsRaw[1] || 4, dimsRaw[2] || 0, dimsRaw[3] ? dimsRaw[3] * unitScale : 0];
				}
				apertures[id] = {
					type: typeOrMacro,
					dims
				};
			} else {
				const prims = macros[typeOrMacro] || macros[addMatch[2]] || [];
				apertures[id] = {
					type: "MACRO",
					macroName: typeOrMacro,
					primitives: prims,
					dims: [0.2, 0.2]
				};
			}
		}
		const parseCoord = (str, intD, decD) => {
			if (!str) return null;
			const sign = str.startsWith("-") ? -1 : 1;
			let digits = str.replace(/^[+-]/, "");
			if (!digits) return null;
			if (zeroSuppression === "T") {
				digits = digits.padEnd(intD + decD, "0");
			}
			const val = parseInt(digits, 10);
			if (isNaN(val)) return null;
			return sign * (val / Math.pow(10, decD)) * unitScale;
		};
		const linearizeArc = (x1, y1, x2, y2, offI, offJ, isCCW, isSingleQuadrant) => {
			let bestI = offI, bestJ = offJ;
			if (isSingleQuadrant) {
				const absI = Math.abs(offI), absJ = Math.abs(offJ);
				const candidates = [
					[absI, absJ],
					[-absI, absJ],
					[absI, -absJ],
					[-absI, -absJ]
				];
				let bestErr = Infinity;
				for (const [ci, cj] of candidates) {
					const r1 = Math.hypot(ci, cj);
					const r2 = Math.hypot(x2 - (x1 + ci), y2 - (y1 + cj));
					const err = Math.abs(r1 - r2);
					let a1 = Math.atan2(-cj, -ci);
					let a2 = Math.atan2(y2 - (y1 + cj), x2 - (x1 + ci));
					let d = isCCW ? a2 - a1 : a1 - a2;
					while (d < 0) d += 2 * Math.PI;
					if (d <= Math.PI / 2 + 1e-4 && err < bestErr) {
						bestErr = err;
						bestI = ci;
						bestJ = cj;
					}
				}
			}
			const cx = x1 + bestI;
			const cy = y1 + bestJ;
			const r = Math.hypot(bestI, bestJ);
			if (r < 1e-7) return [{
				x: x2,
				y: y2
			}];
			let startAngle = Math.atan2(y1 - cy, x1 - cx);
			let endAngle = Math.atan2(y2 - cy, x2 - cx);
			const distEndStart = Math.hypot(x2 - x1, y2 - y1);
			let delta = 0;
			if (distEndStart < 1e-6) {
				delta = isCCW ? 2 * Math.PI : -2 * Math.PI;
			} else {
				if (isCCW) {
					while (endAngle <= startAngle) endAngle += 2 * Math.PI;
					delta = endAngle - startAngle;
				} else {
					while (endAngle >= startAngle) endAngle -= 2 * Math.PI;
					delta = endAngle - startAngle;
				}
			}
			const steps = Math.max(8, Math.ceil(Math.abs(delta) / (Math.PI / 18)));
			const points = [];
			for (let i = 1; i <= steps; i++) {
				const ang = startAngle + (delta * i) / steps;
				points.push({
					x: cx + r * Math.cos(ang),
					y: cy + r * Math.sin(ang)
				});
			}
			return points;
		};
		const items = [];
		let currentX = 0, currentY = 0;
		let currentAperture = null;
		let interpMode = "G01";
		let inRegion = false;
		let regionContours = [];
		let currentContour = [];
		let currentD = "1";
		let isSingleQuadrant = false;
		const cleanText = text.replace(/%[\s\S]*?%/g, "").replace(/[\r\n]/g, "");
		const blocks = cleanText.split("*");
		for (let block of blocks) {
			block = block.trim();
			if (!block || block.startsWith("G04")) continue;
			if (/^M0?[02]$/i.test(block)) break;
			if (/G74(?!\d)/i.test(block)) isSingleQuadrant = true;
			else if (/G75(?!\d)/i.test(block)) isSingleQuadrant = false;
			if (block.includes("G36")) {
				inRegion = true;
				regionContours = [];
				currentContour = [];
			}
			if (/G0?1(?!\d)/i.test(block)) interpMode = "G01";
			else if (/G0?2(?!\d)/i.test(block)) interpMode = "G02";
			else if (/G0?3(?!\d)/i.test(block)) interpMode = "G03";
			const g54Match = block.match(/G54\s*D0*(\d+)/i);
			if (g54Match) {
				const apKey = "D" + parseInt(g54Match[1], 10);
				if (apertures[apKey]) currentAperture = apertures[apKey];
			}
			const apMatch = block.match(/(?:^|[^G])D0*([1-9]\d+)(?!\d)/i);
			if (apMatch) {
				const apKey = "D" + parseInt(apMatch[1], 10);
				if (apertures[apKey]) currentAperture = apertures[apKey];
			}
			const xMatch = block.match(/X([+-]?\d+)/i);
			const yMatch = block.match(/Y([+-]?\d+)/i);
			const iMatch = block.match(/I([+-]?\d+)/i);
			const jMatch = block.match(/J([+-]?\d+)/i);
			const dMatch = block.match(/D0?([123])(?!\d)/i);
			let newX = currentX, newY = currentY;
			if (xMatch) {
				const vx = parseCoord(xMatch[1], intX, decX);
				if (vx !== null) newX = coordMode === "I" ? (currentX + vx) : vx;
			}
			if (yMatch) {
				const vy = parseCoord(yMatch[1], intY, decY);
				if (vy !== null) newY = coordMode === "I" ? (currentY + vy) : vy;
			}
			const offI = iMatch ? (parseCoord(iMatch[1], intX, decX) || 0) : 0;
			const offJ = jMatch ? (parseCoord(jMatch[1], intY, decY) || 0) : 0;
			let op = dMatch ? dMatch[1] : null;
			if (!op && /G55(?!\d)/i.test(block)) op = "3";
			if (op === "1" || op === "2") currentD = op;
			else if (!op && (xMatch || yMatch)) op = currentD;
			if (op === "2") {
				currentX = newX;
				currentY = newY;
				if (inRegion) {
					if (currentContour.length > 0) {
						regionContours.push(currentContour);
						currentContour = [];
					}
					currentContour.push({
						x: currentX,
						y: currentY
					});
				}
			} else if (op === "1") {
				if (interpMode === "G01") {
					if (inRegion) currentContour.push({
						x: newX,
						y: newY
					});
					else items.push({
						type: "line",
						x1: currentX,
						y1: currentY,
						x2: newX,
						y2: newY,
						width: currentAperture ? (currentAperture.dims[0] || 0.1) : 0.1
					});
				} else if (interpMode === "G02" || interpMode === "G03") {
					const arcPts = linearizeArc(currentX, currentY, newX, newY, offI, offJ, interpMode === "G03", isSingleQuadrant);
					if (inRegion) arcPts.forEach(pt => currentContour.push(pt));
					else {
						const width = currentAperture ? (currentAperture.dims[0] || 0.1) : 0.1;
						let lastPt = {
							x: currentX,
							y: currentY
						};
						arcPts.forEach(pt => {
							items.push({
								type: "line",
								x1: lastPt.x,
								y1: lastPt.y,
								x2: pt.x,
								y2: pt.y,
								width
							});
							lastPt = pt;
						});
					}
				}
				currentX = newX;
				currentY = newY;
			} else if (op === "3") {
				currentX = newX;
				currentY = newY;
				if (currentAperture && !inRegion) {
					items.push({
						type: "pad",
						shape: currentAperture.type,
						dims: currentAperture.dims ? [...currentAperture.dims] : [],
						macroName: currentAperture.macroName,
						primitives: currentAperture.primitives
							? currentAperture.primitives.map(p => ({
								...p,
								points: p.points ? p.points.map(pt => ({ ...pt })) : undefined
							}))
							: undefined,
						x: currentX,
						y: currentY
					});
				}
			}
			if (block.includes("G37")) {
				inRegion = false;
				if (currentContour.length > 0) regionContours.push(currentContour);
				if (regionContours.length > 0) items.push({
					type: "region",
					contours: regionContours
				});
				regionContours = [];
				currentContour = [];
			}
		}
		return items;
	}
	static parseMacroBody(body, unitScale) {
		const primitives = [];
		const lines = body.split("*");
		for (let line of lines) {
			line = line.trim();
			if (!line || line.startsWith("0")) continue;
			const tokens = line.split(/[\s,]+/).filter(t => t.length > 0).map(t => parseFloat(t));
			if (tokens.length < 2) continue;
			const code = tokens[0], exposure = tokens[1];
			if (code === 1 && tokens.length >= 5) {
				primitives.push({
					type: "circle",
					exposure,
					diam: tokens[2] * unitScale,
					cx: tokens[3] * unitScale,
					cy: tokens[4] * unitScale
				});
			} else if (code === 20 && tokens.length >= 7) {
				primitives.push({
					type: "line",
					exposure,
					width: tokens[2] * unitScale,
					x1: tokens[3] * unitScale,
					y1: tokens[4] * unitScale,
					x2: tokens[5] * unitScale,
					y2: tokens[6] * unitScale,
					rot: tokens[7] || 0
				});
			} else if (code === 21 && tokens.length >= 6) {
				primitives.push({
					type: "rect",
					exposure,
					w: tokens[2] * unitScale,
					h: tokens[3] * unitScale,
					cx: tokens[4] * unitScale,
					cy: tokens[5] * unitScale,
					rot: tokens[6] || 0
				});
			} else if (code === 4) {
				let rot = 0, endIdx = tokens.length;
				if ((tokens.length - 3) % 2 === 1) {
					rot = tokens[tokens.length - 1];
					endIdx = tokens.length - 1;
				}
				const pts = [];
				for (let i = 3; i < endIdx; i += 2) {
					if (i + 1 < endIdx) pts.push({
						x: tokens[i] * unitScale,
						y: tokens[i + 1] * unitScale
					});
				}
				primitives.push({
					type: "polygon",
					exposure,
					points: pts,
					rot
				});
			}
		}
		return primitives;
	}
}
// TOÁN HỌC & HÌNH HỌC TÍNH TOÁN
function toUnit(valInMM) {
	return valInMM * UNITS[currentUnit].scale;
}
function formatUnitVal(valInMM) {
	if (valInMM === null || valInMM === undefined || isNaN(valInMM)) return `0${UNITS[currentUnit].label}`;
	return `${toUnit(valInMM).toFixed(UNITS[currentUnit].decimals)}${UNITS[currentUnit].label}`;
}
function getGeometryCenter(item) {
	if (item.type === "pad") return {
		x: item.x,
		y: item.y,
		label: `Pad ${item.shape}`,
		item
	};
	if (item.type === "line") return {
		x: (item.x1 + item.x2) / 2,
		y: (item.y1 + item.y2) / 2,
		label: "Track",
		item
	};
	if (item.type === "region" && item.contours && item.contours.length > 0) {
		let minX = Infinity,
			maxX = -Infinity,
			minY = Infinity,
			maxY = -Infinity;
		item.contours.forEach(c => c.forEach(p => {
			if (p.x < minX) minX = p.x;
			if (p.x > maxX) maxX = p.x;
			if (p.y < minY) minY = p.y;
			if (p.y > maxY) maxY = p.y;
		}));
		return {
			x: (minX + maxX) / 2,
			y: (minY + maxY) / 2,
			label: "Region",
			item
		};
	}
	return null;
}
function getItemBoundingBox(item) {
	if (item.type === "pad") {
		if (item.shape === "MACRO" && item.primitives && item.primitives.length > 0) {
			let minX = Infinity,
				maxX = -Infinity,
				minY = Infinity,
				maxY = -Infinity;
			item.primitives.forEach(p => {
				if (p.type === "circle") {
					minX = Math.min(minX, item.x + p.cx - p.diam / 2);
					maxX = Math.max(maxX, item.x + p.cx + p.diam / 2);
					minY = Math.min(minY, item.y + p.cy - p.diam / 2);
					maxY = Math.max(maxY, item.y + p.cy + p.diam / 2);
				} else if (p.type === "line") {
					const r = p.width / 2;
					minX = Math.min(minX, item.x + Math.min(p.x1, p.x2) - r);
					maxX = Math.max(maxX, item.x + Math.max(p.x1, p.x2) + r);
					minY = Math.min(minY, item.y + Math.min(p.y1, p.y2) - r);
					maxY = Math.max(maxY, item.y + Math.max(p.y1, p.y2) + r);
				} else if (p.type === "rect") {
					const w2 = p.w / 2, h2 = p.h / 2;
					minX = Math.min(minX, item.x + p.cx - w2);
					maxX = Math.max(maxX, item.x + p.cx + w2);
					minY = Math.min(minY, item.y + p.cy - h2);
					maxY = Math.max(maxY, item.y + p.cy + h2);
				} else if (p.type === "polygon" && p.points) {
					p.points.forEach(pt => {
						minX = Math.min(minX, item.x + pt.x);
						maxX = Math.max(maxX, item.x + pt.x);
						minY = Math.min(minY, item.y + pt.y);
						maxY = Math.max(maxY, item.y + pt.y);
					});
				}
			});
			if (isFinite(minX)) return {
				minX,
				maxX,
				minY,
				maxY
			};
		}
		const w = item.dims ? (item.dims[0] || 0.2) : 0.2;
		const h = item.dims ? (item.dims[1] || w) : w;
		return {
			minX: item.x - w / 2,
			maxX: item.x + w / 2,
			minY: item.y - h / 2,
			maxY: item.y + h / 2
		};
	} else if (item.type === "line") {
		const r = (item.width || 0.1) / 2;
		return {
			minX: Math.min(item.x1, item.x2) - r,
			maxX: Math.max(item.x1, item.x2) + r,
			minY: Math.min(item.y1, item.y2) - r,
			maxY: Math.max(item.y1, item.y2) + r
		};
	} else if (item.type === "region" && item.contours && item.contours.length > 0) {
		let minX = Infinity,
			maxX = -Infinity,
			minY = Infinity,
			maxY = -Infinity;
		item.contours.forEach(c => c.forEach(p => {
			if (p.x < minX) minX = p.x;
			if (p.x > maxX) maxX = p.x;
			if (p.y < minY) minY = p.y;
			if (p.y > maxY) maxY = p.y;
		}));
		return {
			minX,
			maxX,
			minY,
			maxY
		};
	}
	return null;
}
// Kiểm tra item có đang được bật hiển thị hay không
function isItemVisible(item) {
	const displayPads = document.getElementById("displayPads");
	const displayTracks = document.getElementById("displayTracks");
	const displayRegions = document.getElementById("displayRegions");
	if (item.type === "pad" && displayPads && !displayPads.checked) return false;
	if (item.type === "line" && displayTracks && !displayTracks.checked) return false;
	if (item.type === "region" && displayRegions && !displayRegions.checked) return false;
	return true;
}
function findNearestGeometry(wx, wy) {
	const maxDist = 25 / zoom;
	let closestItem = null, closestCenter = null;
	let minDist = maxDist;
	for (const layer of layers) {
		if (!layer.visible) continue;
		for (const item of layer.items) {
			if (!isItemVisible(item)) continue;
			const center = getGeometryCenter(item);
			if (center) {
				const dist = Math.hypot(center.x - wx, center.y - wy);
				if (dist < minDist) {
					minDist = dist;
					closestItem = item;
					closestCenter = center;
				}
			}
		}
	}
	return {
		item: closestItem,
		center: closestCenter
	};
}
function findNearestCadPoint(wx, wy) {
	if (!cadVisible || cadPoints.length === 0) return null;
	const maxDist = 25 / zoom;
	let closest = null;
	let minDist = maxDist;
	for (const pt of cadPoints) {
		const dist = Math.hypot(pt.x - wx, pt.y - wy);
		if (dist < minDist) {
			minDist = dist;
			closest = pt;
		}
	}
	return closest;
}
function getSelectPointMode() {
	const checked = document.querySelector("input[name='select-point']:checked");
	return checked ? checked.value : "gbr";
}
// Hàm bổ trợ: Bỏ chọn tất cả các vùng/điểm đang chọn
function clearAllSelections() {
	pinnedPoint = null;
	measureStart = null;
	measureEnd = null;
	selectedGeometries = [];
	calculatedCentroid = null;
	currentSelectedBounds = null;
	boxStartWorld = null;
	boxEndWorld = null;
	isBoxSelecting = false;
	selectedGbrPoint = null;
	selectedCadPoint = null;
	showAlignLine = false;
	const btnMovetozero = document.getElementById("btnMovetozero");
	const btnRotate = document.getElementById("btnRotate");
	if (btnMovetozero) btnMovetozero.classList.add("not-allowed");
	const centerCarrierBtn = document.getElementById("centerCarrier");
	if (centerCarrierBtn) centerCarrierBtn.classList.add("not-allowed");
}
// KẾT NỐI DOM VÀ QUẢN LÝ GIAO DIỆN
document.addEventListener("DOMContentLoaded", () => {
	const container = document.getElementById("canvasContainer");
	const canvas = document.createElement("canvas");
	canvas.id = "gerberCanvas";
	container.appendChild(canvas);
	const ctx = canvas.getContext("2d");
	const importInput = document.getElementById("importGerber");
	const layerList = document.getElementById("layerList");
	const lblLayerCount = document.getElementById("lblLayerCount");
	const displayGrid = document.getElementById("displayGrid");
	const displayOrigin = document.getElementById("displayOrigin");
	const displayPads = document.getElementById("displayPads");
	const displayTracks = document.getElementById("displayTracks");
	const displayRegions = document.getElementById("displayRegions");
	const btnMove = document.getElementById("btnMove");
	const btnSelectpoint = document.getElementById("btnSelectpoint");
	const btnSelectarea = document.getElementById("btnSelectarea");
	const btnMeasure = document.getElementById("btnMeasure");
	const btnUnselect = document.getElementById("btnUnselect");
	const btnMovetozero = document.getElementById("btnMovetozero");
	const boxArea = document.getElementById("boxArea");
	const boxMeasure = document.getElementById("boxMeasure");
	const realtimeX = document.getElementById("realtimeX");
	const realtimeY = document.getElementById("realtimeY");
	const pointX = document.getElementById("pointX");
	const pointY = document.getElementById("pointY");
	const pointW = document.getElementById("pointW");
	const pointH = document.getElementById("pointH");
	const measureX1 = document.getElementById("measureX1");
	const measureY1 = document.getElementById("measureY1");
	const measureX2 = document.getElementById("measureX2");
	const measureY2 = document.getElementById("measureY2");
	const measureW = document.getElementById("measureW");
	// DOM CAD & Alignment
	const importCadInput = document.getElementById("importCad");
	const dropzoneCad = document.getElementById("dropzoneCad");
	const tableCad = document.getElementById("tableCad");
	const tableCadWrap = document.getElementById("tableCadWrap");
	const confirmCadBtn = document.getElementById("confirmCad");
	const cadList = document.getElementById("cadList");
	const pointGbrX = document.getElementById("pointGbrX");
	const pointGbrY = document.getElementById("pointGbrY");
	const pointCadX = document.getElementById("pointCadX");
	const pointCadY = document.getElementById("pointCadY");
	const alignX = document.getElementById("alignX");
	const alignY = document.getElementById("alignY");
	const moveCadBtn = document.getElementById("moveCad");
	const checkAxisBtn = document.getElementById("checkAxis");
	const selectPointRadios = document.querySelectorAll("input[name='select-point']");
	const moveGerberX = document.getElementById("moveGerberX");
	const moveGerberY = document.getElementById("moveGerberY");
	const moveGerberBtn = document.getElementById("moveGerber");
	const carrierX = document.getElementById("carrierX");
	const carrierY = document.getElementById("carrierY");
	const displayCarrierBtn = document.getElementById("displayCarrier");
	const centerCarrierBtn = document.getElementById("centerCarrier");
	function resizeCanvas() {
		canvas.width = container.clientWidth;
		canvas.height = container.clientHeight;
		requestAnimationFrame(draw);
	}
	window.addEventListener("resize", resizeCanvas);
	function worldToScreen(wx, wy) {
		return {
			x: canvas.width / 2 + panX + wx * zoom,
			y: canvas.height / 2 + panY - wy * zoom
		};
	}
	function screenToWorld(sx, sy) {
		return {
			x: (sx - canvas.width / 2 - panX) / zoom,
			y: (canvas.height / 2 + panY - sy) / zoom
		};
	}
	// =========================================================================
	// IMPORT FILE CAD (.TXT / .CSV) VÀ HIỂN THỊ BẢNG #tableCad
	// =========================================================================
	function handleCadFile(file) {
		if (!file) return;
		const ext = file.name.split(".").pop().toLowerCase();
		if (ext !== "txt" && ext !== "csv") {
			alert('Chỉ hỗ trợ file CAD định dạng ".csv" hoặc ".txt"!');
			return;
		}
		const reader = new FileReader();
		reader.onload = (event) => {
			const rows = parseDelimitedText(event.target.result);
			if (!rows || rows.length === 0) {
				alert("File CAD không có dữ liệu!");
				return;
			}
			pendingCadFileName = file.name;
			rawCadRows = rows;
			renderCadTable(rows);
		};
		reader.readAsText(file, "utf-8");
	}
	function renderCadTable(rows) {
		const previewLimit = 50;
		const sampleRows = rows.slice(0, previewLimit);
		const colCount = sampleRows.reduce((max, r) => Math.max(max, r.length), 0);
		if (colCount === 0) return;
		cadColumnMappings = guessCadColumnMappings(rows[0], colCount);
		const thead = document.createElement("thead");
		const headerTr = document.createElement("tr");
		for (let c = 0; c < colCount; c++) {
			const th = document.createElement("th");
			const currentVal = cadColumnMappings[c];
			const selectList = document.createElement("div");
			selectList.className = "option-select-list";
			const selectBtn = document.createElement("div");
			selectBtn.className = "option-select toggle-dropdown" + (currentVal !== "null" ? " is-mapped" : "");
			selectBtn.textContent = CAD_FIELD_LABELS[currentVal] || "Null";
			const optionsList = document.createElement("div");
			optionsList.className = "option-list";
			["ref", "posX", "posY", "posR", "null"].forEach(val => {
				const span = document.createElement("span");
				span.setAttribute("data-value", val);
				span.textContent = CAD_FIELD_LABELS[val];
				span.addEventListener("click", (e) => {
					e.stopPropagation();
					cadColumnMappings[c] = val;
					selectBtn.textContent = CAD_FIELD_LABELS[val];
					selectBtn.classList.toggle("is-mapped", val !== "null");
					optionsList.classList.remove("is-open");
				});
				optionsList.appendChild(span);
			});
			selectBtn.addEventListener("click", (e) => {
				e.stopPropagation();
				document.querySelectorAll(".option-list").forEach(list => {
					if (list !== optionsList) list.classList.remove("is-open");
				});
				optionsList.classList.toggle("is-open");
			});
			selectList.appendChild(selectBtn);
			selectList.appendChild(optionsList);
			th.appendChild(selectList);
			headerTr.appendChild(th);
		}
		thead.appendChild(headerTr);
		const tbody = document.createElement("tbody");
		const firstRowLooksLikeHeader = rows[0].some(cell => /[a-zA-Z]/.test(cell)) &&
			rows[0].filter(cell => cell !== "" && !isNaN(Number(cell))).length < 2;
		sampleRows.forEach((row, rIdx) => {
			const tr = document.createElement("tr");
			if (rIdx === 0 && firstRowLooksLikeHeader) {
				tr.classList.add("is-header-row");
			}
			for (let c = 0; c < colCount; c++) {
				const td = document.createElement("td");
				td.textContent = row[c] !== undefined ? row[c] : "";
				tr.appendChild(td);
			}
			tbody.appendChild(tr);
		});
		tableCad.innerHTML = "";
		tableCad.appendChild(thead);
		tableCad.appendChild(tbody);
		tableCadWrap.classList.add("is-visible");
		tableCad.classList.add("is-visible");
		dropzoneCad.classList.add("is-compact");
		dropzoneCad.querySelector(".txt").textContent = `${pendingCadFileName} (${rows.length} dòng) — Nhấn hoặc kéo thả để đổi file khác`;
		confirmCadBtn.classList.remove("not-allowed");
	}
	importCadInput.addEventListener("change", (e) => {
		if (e.target.files && e.target.files.length > 0) {
			handleCadFile(e.target.files[0]);
		}
		importCadInput.value = "";
	});
	dropzoneCad.addEventListener("dragenter", (e) => {
		e.preventDefault();
		dropzoneCad.classList.add("is-dragover");
	});
	dropzoneCad.addEventListener("dragover", (e) => {
		e.preventDefault();
		if (!dropzoneCad.classList.contains("is-dragover")) {
			dropzoneCad.classList.add("is-dragover");
		}
	});
	dropzoneCad.addEventListener("dragleave", (e) => {
		e.preventDefault();
		if (!dropzoneCad.contains(e.relatedTarget)) {
			dropzoneCad.classList.remove("is-dragover");
		}
	});
	dropzoneCad.addEventListener("drop", (e) => {
		e.preventDefault();
		dropzoneCad.classList.remove("is-dragover");
		if (e.dataTransfer && e.dataTransfer.files.length > 0) {
			handleCadFile(e.dataTransfer.files[0]);
		}
	});
	confirmCadBtn.addEventListener("click", () => {
		if (confirmCadBtn.classList.contains("not-allowed") || rawCadRows.length === 0) return;
		// Kiểm tra trùng cột ánh xạ
		const seen = {};
		const colIdx = { ref: -1, posX: -1, posY: -1, posR: -1 };
		for (let i = 0; i < cadColumnMappings.length; i++) {
			const field = cadColumnMappings[i];
			if (field === "null") continue;
			if (seen[field] !== undefined) {
				alert(`Cột "${CAD_FIELD_LABELS[field]}" đang được chọn nhiều lần. Vui lòng chọn mỗi trường tối đa 1 cột!`);
				return;
			}
			seen[field] = i;
			colIdx[field] = i;
		}
		if (colIdx.ref === -1 || colIdx.posX === -1 || colIdx.posY === -1) {
			alert("Vui lòng chọn đủ 3 cột bắt buộc: Ref *, Pos X *, Pos Y *!");
			return;
		}
		const parsedPoints = [];
		rawCadRows.forEach((row, idx) => {
			const refVal = (row[colIdx.ref] || "").trim();
			const rawX = (row[colIdx.posX] || "").replace(",", ".").trim();
			const rawY = (row[colIdx.posY] || "").replace(",", ".").trim();
			const x = parseFloat(rawX);
			const y = parseFloat(rawY);
			if (!refVal || isNaN(x) || isNaN(y) || !isFinite(x) || !isFinite(y)) {
				return; // Bỏ qua dòng tiêu đề hoặc dòng không hợp lệ
			}
			let rot = 0;
			if (colIdx.posR !== -1) {
				const rawR = (row[colIdx.posR] || "").replace(",", ".").trim();
				const rVal = parseFloat(rawR);
				if (!isNaN(rVal) && isFinite(rVal)) rot = rVal;
			}
			parsedPoints.push({
				id: idx,
				ref: refVal,
				x,
				y,
				rot
			});
		});
		if (parsedPoints.length === 0) {
			alert("Không tìm thấy điểm toạ độ hợp lệ nào theo cấu hình cột đã chọn!");
			return;
		}
		cadPoints = parsedPoints;
		cadFileName = pendingCadFileName;
		cadVisible = true;
		cadSearchQuery = "";
		selectedCadPoint = null;
		showAlignLine = false;
		document.getElementById("formatCad").classList.remove("is-open");
		updateCadList();
		updateAlignmentUI();
		if (layers.length === 0) fitView();
		else requestAnimationFrame(draw);
	});
	function updateCadList() {
		if (cadPoints.length === 0) {
			cadList.innerHTML = `<span class="empty-state">Null file CAD.</span>`;
			return;
		}
		cadList.innerHTML = "";
		const header = document.createElement("div");
		header.className = "cad-layer-header";
		header.innerHTML = `
			<input type="checkbox" id="chkCadVisible" ${cadVisible ? "checked" : ""}>
			<input type="color" id="colCadColor" value="${cadColor}">
			<div class="cad-file-meta">
				<span class="name-layer" title="${escapeHtml(cadFileName)}">${escapeHtml(cadFileName)}</span>
				<span class="count-layer">${cadPoints.length} điểm</span>
			</div>
			<button class="del-cad" title="Xoá file CAD"></button>
		`;
		header.querySelector("#chkCadVisible").addEventListener("change", (e) => {
			cadVisible = e.target.checked;
			requestAnimationFrame(draw);
		});
		header.querySelector("#colCadColor").addEventListener("input", (e) => {
			cadColor = e.target.value;
			requestAnimationFrame(draw);
		});
		header.querySelector(".del-cad").addEventListener("click", () => {
			cadPoints = [];
			cadFileName = "";
			cadSearchQuery = "";
			selectedCadPoint = null;
			showAlignLine = false;
			updateCadList();
			updateAlignmentUI();
			requestAnimationFrame(draw);
		});
		cadList.appendChild(header);
		const searchInput = document.createElement("input");
		searchInput.type = "text";
		searchInput.className = "cad-search";
		searchInput.placeholder = "Tìm Ref (VD: C201)...";
		searchInput.value = cadSearchQuery;
		const previewContainer = document.createElement("div");
		previewContainer.className = "cad-points-preview";
		function renderPointsPreview() {
			const q = cadSearchQuery.trim().toLowerCase();
			const filtered = q ? cadPoints.filter(p => p.ref.toLowerCase().includes(q)) : cadPoints;
			const maxShow = 100;
			previewContainer.innerHTML = "";
			filtered.slice(0, maxShow).forEach(pt => {
				const row = document.createElement("div");
				row.className = "cad-point-item";
				if (selectedCadPoint && selectedCadPoint.ref === pt.ref &&
					Math.abs(selectedCadPoint.x - pt.x) < 1e-6 &&
					Math.abs(selectedCadPoint.y - pt.y) < 1e-6) {
					row.classList.add("is-selected");
				}
				row.innerHTML = `
					<span class="ref">${escapeHtml(pt.ref)}</span>
					<span class="coords">${toUnit(pt.x).toFixed(2)}, ${toUnit(pt.y).toFixed(2)}</span>
				`;
				row.title = `${pt.ref} | X: ${formatUnitVal(pt.x)} | Y: ${formatUnitVal(pt.y)} | R: ${pt.rot}°`;
				row.addEventListener("click", () => {
					const cadRadio = document.querySelector("input[name='select-point'][value='cad']");
					if (cadRadio) cadRadio.checked = true;
					selectedCadPoint = { x: pt.x, y: pt.y, ref: pt.ref };
					pinnedPoint = { x: pt.x, y: pt.y };
					if (activeTool !== "SELECT_POINT") setTool("SELECT_POINT");
					else {
						updateAlignmentUI();
						updateInfoUI();
						renderPointsPreview();
						requestAnimationFrame(draw);
					}
				});
				previewContainer.appendChild(row);
			});
			if (filtered.length > maxShow) {
				const more = document.createElement("div");
				more.className = "cad-more-note";
				more.textContent = `... và ${filtered.length - maxShow} điểm khác (nhập để lọc)`;
				previewContainer.appendChild(more);
			}
		}
		searchInput.addEventListener("input", (e) => {
			cadSearchQuery = e.target.value;
			renderPointsPreview();
		});
		cadList.appendChild(searchInput);
		cadList.appendChild(previewContainer);
		renderPointsPreview();
	}
	function updateAlignmentUI() {
		if (selectedGbrPoint) {
			pointGbrX.value = formatUnitVal(selectedGbrPoint.x);
			pointGbrY.value = formatUnitVal(selectedGbrPoint.y);
		} else {
			pointGbrX.value = "";
			pointGbrY.value = "";
		}
		if (selectedCadPoint) {
			pointCadX.value = formatUnitVal(selectedCadPoint.x);
			pointCadY.value = formatUnitVal(selectedCadPoint.y);
		} else {
			pointCadX.value = "";
			pointCadY.value = "";
		}
		const hasBoth = Boolean(selectedGbrPoint && selectedCadPoint);
		checkAxisBtn.classList.toggle("not-allowed", !hasBoth);
		moveCadBtn.classList.toggle("not-allowed", !(hasBoth && cadPoints.length > 0));
		if (hasBoth && showAlignLine) {
			const dx = selectedCadPoint.x - selectedGbrPoint.x;
			const dy = selectedCadPoint.y - selectedGbrPoint.y;
			alignX.value = formatUnitVal(dx);
			alignY.value = formatUnitVal(dy);
		} else {
			alignX.value = "";
			alignY.value = "";
		}
	}
	// Chuyển radio gbr -> tự động bật Select area; cad -> tự động bật Select point
	selectPointRadios.forEach(radio => {
		radio.addEventListener("change", () => {
			const targetTool = radio.value === "gbr" ? "SELECT_AREA" : "SELECT_POINT";
			if (activeTool !== targetTool) {
				setTool(targetTool);
			} else {
				requestAnimationFrame(draw);
			}
		});
	});
	// Nút #checkAxis: tính khoảng cách (cad - gerber)
	checkAxisBtn.addEventListener("click", () => {
		if (checkAxisBtn.classList.contains("not-allowed")) return;
		if (!selectedGbrPoint || !selectedCadPoint) return;
		const dx = selectedCadPoint.x - selectedGbrPoint.x;
		const dy = selectedCadPoint.y - selectedGbrPoint.y;
		showAlignLine = true;
		alignX.value = formatUnitVal(dx);
		alignY.value = formatUnitVal(dy);
		requestAnimationFrame(draw);
	});
	// Nút #moveCad: dịch chuyển toàn bộ file CAD về toạ độ Gerber theo gốc (cad - gerber)
	moveCadBtn.addEventListener("click", () => {
		if (moveCadBtn.classList.contains("not-allowed")) return;
		if (!selectedGbrPoint || !selectedCadPoint || cadPoints.length === 0) return;
		const dx = selectedCadPoint.x - selectedGbrPoint.x;
		const dy = selectedCadPoint.y - selectedGbrPoint.y;
		cadPoints.forEach(pt => {
			pt.x -= dx;
			pt.y -= dy;
		});
		selectedCadPoint.x -= dx;
		selectedCadPoint.y -= dy;
		pinnedPoint = { x: selectedCadPoint.x, y: selectedCadPoint.y };
		showAlignLine = true;
		updateAlignmentUI();
		updateCadList();
		updateInfoUI();
		requestAnimationFrame(draw);
	});
	// =========================================================================
	// DỊCH CHUYỂN GERBER THEO ĐỘ DỜI X, Y (MM)
	// =========================================================================
	function parseMoveOffset(raw) {
		const trimmed = String(raw ?? "").replace(",", ".").trim();
		if (trimmed === "") return 0;
		const val = Number(trimmed);
		return Number.isFinite(val) ? val : NaN;
	}
	function updateMoveGerberState() {
		if (!moveGerberBtn) return;
		const dx = parseMoveOffset(moveGerberX.value);
		const dy = parseMoveOffset(moveGerberY.value);
		const hasLayers = layers.length > 0;
		const validNums = !isNaN(dx) && !isNaN(dy);
		const hasDelta = dx !== 0 || dy !== 0;
		moveGerberBtn.classList.toggle("not-allowed", !(hasLayers && validNums && hasDelta));
	}
	function shiftGerberLayers(dx, dy) {
		layers.forEach(l => {
			l.items.forEach(it => {
				if (it.x !== undefined) it.x += dx;
				if (it.y !== undefined) it.y += dy;
				if (it.x1 !== undefined) {
					it.x1 += dx;
					it.x2 += dx;
					it.y1 += dy;
					it.y2 += dy;
				}
				if (it.type === "region" && it.contours) {
					it.contours.forEach(c => c.forEach(p => {
						p.x += dx;
						p.y += dy;
					}));
				}
			});
		});
		if (currentSelectedBounds) {
			currentSelectedBounds.minX += dx;
			currentSelectedBounds.maxX += dx;
			currentSelectedBounds.minY += dy;
			currentSelectedBounds.maxY += dy;
			if (boxStartWorld && boxEndWorld) {
				boxStartWorld.x += dx;
				boxStartWorld.y += dy;
				boxEndWorld.x += dx;
				boxEndWorld.y += dy;
			}
			if (calculatedCentroid) {
				calculatedCentroid.x += dx;
				calculatedCentroid.y += dy;
			}
		}
		if (selectedGbrPoint) {
			selectedGbrPoint.x += dx;
			selectedGbrPoint.y += dy;
		}
	}
	if (moveGerberX && moveGerberY && moveGerberBtn) {
		[moveGerberX, moveGerberY].forEach(inp => {
			inp.addEventListener("input", updateMoveGerberState);
			inp.addEventListener("keydown", (e) => {
				if (e.key === "Enter") {
					e.preventDefault();
					moveGerberBtn.click();
				}
			});
		});
		moveGerberBtn.addEventListener("click", () => {
			if (moveGerberBtn.classList.contains("not-allowed") || layers.length === 0) return;
			const dx = parseMoveOffset(moveGerberX.value);
			const dy = parseMoveOffset(moveGerberY.value);
			if (isNaN(dx) || isNaN(dy)) {
				alert("Vui lòng nhập số hợp lệ (mm) vào ô X và Y!");
				return;
			}
			if (dx === 0 && dy === 0) return;
			shiftGerberLayers(dx, dy);
			updateAlignmentUI();
			updateInfoUI();
			requestAnimationFrame(draw);
		});
	}
	// =========================================================================
	// HIỂN THỊ CARRIER (GIÁ ĐỠ BẢN MẠCH) TẠI GỐC (0, 0)
	// =========================================================================
	function getValidCarrierSize() {
		if (!carrierX || !carrierY) return null;
		const w = parseMoveOffset(carrierX.value);
		const h = parseMoveOffset(carrierY.value);
		if (!isNaN(w) && !isNaN(h) && w > 0 && h > 0) return { width: w, height: h };
		return null;
	}
	function updateCenterCarrierState() {
		if (!centerCarrierBtn) return;
		const hasCarrier = Boolean(getValidCarrierSize());
		const canCenter = hasCarrier && layers.length > 0 && Boolean(currentSelectedBounds);
		centerCarrierBtn.classList.toggle("not-allowed", !canCenter);
	}
	function updateCarrierBtnState() {
		if (!displayCarrierBtn || !carrierX || !carrierY) return;
		const size = getValidCarrierSize();
		displayCarrierBtn.classList.toggle("not-allowed", !size);
		if (carrierX.value.trim() === "" && carrierY.value.trim() === "" && carrierRect) {
			carrierRect = null;
			requestAnimationFrame(draw);
		}
		updateCenterCarrierState();
	}
	if (carrierX && carrierY && displayCarrierBtn) {
		[carrierX, carrierY].forEach(inp => {
			inp.addEventListener("input", updateCarrierBtnState);
			inp.addEventListener("keydown", (e) => {
				if (e.key === "Enter") {
					e.preventDefault();
					displayCarrierBtn.click();
				}
			});
		});
		displayCarrierBtn.addEventListener("click", () => {
			if (displayCarrierBtn.classList.contains("not-allowed")) return;
			const w = parseMoveOffset(carrierX.value);
			const h = parseMoveOffset(carrierY.value);
			if (isNaN(w) || isNaN(h) || w <= 0 || h <= 0) {
				alert("Vui lòng nhập chiều dài X và chiều rộng Y lớn hơn 0 (mm)!");
				return;
			}
			carrierRect = { width: w, height: h };
			if (layers.length === 0 && cadPoints.length === 0) fitView();
			else requestAnimationFrame(draw);
		});
	}
	if (centerCarrierBtn) {
		centerCarrierBtn.addEventListener("click", () => {
			if (centerCarrierBtn.classList.contains("not-allowed")) return;
			const size = getValidCarrierSize();
			if (!size) {
				alert("Vui lòng nhập chiều dài X và chiều rộng Y lớn hơn 0 (mm)!");
				return;
			}
			if (layers.length === 0 || !currentSelectedBounds) return;
			carrierRect = { width: size.width, height: size.height };
			const selCx = (currentSelectedBounds.minX + currentSelectedBounds.maxX) / 2;
			const selCy = (currentSelectedBounds.minY + currentSelectedBounds.maxY) / 2;
			const carrierCx = size.width / 2;
			const carrierCy = size.height / 2;
			shiftGerberLayers(carrierCx - selCx, carrierCy - selCy);
			updateAlignmentUI();
			updateInfoUI();
			fitView();
		});
	}
	// TẢI VÀ QUẢN LÝ LAYER GERBER
	function loadFiles(files) {
		const fileArray = Array.from(files);
		if (!fileArray.length) return;
		fileArray.forEach((file) => {
			const reader = new FileReader();
			reader.onload = (event) => {
				const items = GerberParser.parse(event.target.result, file.name);
				const color = PRESET_COLORS[layers.length % PRESET_COLORS.length];
				layers.push({
					id: Date.now() + Math.random(),
					name: file.name,
					visible: true,
					color,
					items
				});
				updateSidebar();
				if (layers.length === 1 && cadPoints.length === 0) fitView();
				else requestAnimationFrame(draw);
			};
			reader.readAsText(file);
		});
	}
	importInput.addEventListener("change", (e) => {
		loadFiles(e.target.files);
		importInput.value = "";
	});
	// Bắt sự kiện khi kéo file vào vùng layerList
	layerList.addEventListener("dragenter", (e) => {
		e.preventDefault();
		layerList.classList.add("is-dragover");
	});
	layerList.addEventListener("dragover", (e) => {
		e.preventDefault();
		if (!layerList.classList.contains("is-dragover")) {
			layerList.classList.add("is-dragover");
		}
	});
	layerList.addEventListener("dragleave", (e) => {
		e.preventDefault();
		if (!layerList.contains(e.relatedTarget)) {
			layerList.classList.remove("is-dragover");
		}
	});
	layerList.addEventListener("drop", (e) => {
		e.preventDefault();
		layerList.classList.remove("is-dragover");
		if (e.dataTransfer && e.dataTransfer.files.length > 0) loadFiles(e.dataTransfer.files);
	});
	function updateSidebar() {
		lblLayerCount.textContent = layers.length;
		updateMoveGerberState();
		updateCenterCarrierState();
		if (layers.length === 0) {
			layerList.innerHTML = `<span class="empty-state">Drag and drop a file or click "Open file Gerber".</span>`;
			return;
		}
		layerList.innerHTML = "";
		layers.forEach((layer, idx) => {
			const itemEl = document.createElement("div");
			itemEl.classList.add("layer");
			itemEl.innerHTML = `
				<input type="checkbox" ${layer.visible ? "checked" : ""}>
				<input type="color" value="${layer.color}">
				<span class="name-layer" title="${escapeHtml(layer.name)}">${escapeHtml(layer.name)}</span>
				<button class="del-layer"></button>
			`;
			const chk = itemEl.querySelector("input[type='checkbox']");
			const col = itemEl.querySelector("input[type='color']");
			const del = itemEl.querySelector(".del-layer");
			chk.addEventListener("change", (e) => {
				layers[idx].visible = e.target.checked;
				requestAnimationFrame(draw);
			});
			col.addEventListener("input", (e) => {
				layers[idx].color = e.target.value;
				requestAnimationFrame(draw);
			});
			del.addEventListener("click", () => {
				layers.splice(idx, 1);
				updateSidebar();
				requestAnimationFrame(draw);
			});
			layerList.appendChild(itemEl);
		});
	}
	function getOverallBoundingBox() {
		let minX = Infinity,
			maxX = -Infinity,
			minY = Infinity,
			maxY = -Infinity;
		let hasItems = false;
		layers.forEach(l => {
			if (!l.visible) return;
			l.items.forEach(it => {
				if (!isItemVisible(it)) return;
				const bbox = getItemBoundingBox(it);
				if (bbox) {
					hasItems = true;
					if (bbox.minX < minX) minX = bbox.minX;
					if (bbox.maxX > maxX) maxX = bbox.maxX;
					if (bbox.minY < minY) minY = bbox.minY;
					if (bbox.maxY > maxY) maxY = bbox.maxY;
				}
			});
		});
		if (cadVisible && cadPoints.length > 0) {
			cadPoints.forEach(pt => {
				hasItems = true;
				if (pt.x < minX) minX = pt.x;
				if (pt.x > maxX) maxX = pt.x;
				if (pt.y < minY) minY = pt.y;
				if (pt.y > maxY) maxY = pt.y;
			});
		}
		if (carrierRect) {
			hasItems = true;
			if (0 < minX) minX = 0;
			if (carrierRect.width > maxX) maxX = carrierRect.width;
			if (0 < minY) minY = 0;
			if (carrierRect.height > maxY) maxY = carrierRect.height;
		}
		return hasItems ? { minX, maxX, minY, maxY } : null;
	}
	function fitView() {
		const bbox = getOverallBoundingBox();
		if (!bbox) {
			zoom = SCREEN_PHYSICAL_PX_PER_MM;
			panX = 0;
			panY = 0;
		} else {
			const w = Math.max(bbox.maxX - bbox.minX, 1);
			const h = Math.max(bbox.maxY - bbox.minY, 1);
			const cx = (bbox.minX + bbox.maxX) / 2;
			const cy = (bbox.minY + bbox.maxY) / 2;
			const scaleX = (canvas.width * 0.8) / w;
			const scaleY = (canvas.height * 0.8) / h;
			zoom = Math.min(scaleX, scaleY);
			panX = -cx * zoom;
			panY = cy * zoom;
		}
		updateZoomLabel();
		requestAnimationFrame(draw);
	}
	// CHUYỂN ĐỔI TOOL & ĐIỀU KHIỂN TRẠNG THÁI NÚT
	function setTool(tool) {
		activeTool = tool;
		if (tool === "MOVE") {
			clearAllSelections();
			updateAlignmentUI();
		}
		btnMove.classList.toggle("active", tool === "MOVE");
		btnSelectpoint.classList.toggle("active", tool === "SELECT_POINT");
		btnSelectarea.classList.toggle("active", tool === "SELECT_AREA");
		btnMeasure.classList.toggle("active", tool === "MEASURE");
		if (tool !== "MOVE") {
			btnUnselect.classList.remove("not-allowed");
		} else {
			btnUnselect.classList.add("not-allowed");
		}
		if (tool === "SELECT_AREA" && currentSelectedBounds) {
			btnMovetozero.classList.remove("not-allowed");
		} else {
			btnMovetozero.classList.add("not-allowed");
		}
		if (tool === "SELECT_POINT" || tool === "SELECT_AREA") {
			boxArea.style.display = "flex";
			boxMeasure.style.display = "none";
		} else if (tool === "MEASURE") {
			boxArea.style.display = "none";
			boxMeasure.style.display = "flex";
		} else {
			boxArea.style.display = "none";
			boxMeasure.style.display = "none";
		}
		canvas.style.cursor = tool === "MOVE" ? "grab" : "crosshair";
		updateInfoUI();
		updateAlignmentUI();
		requestAnimationFrame(draw);
	}
	btnMove.addEventListener("click", () => setTool("MOVE"));
	btnSelectpoint.addEventListener("click", () => {
		const cadRadio = document.querySelector("input[name='select-point'][value='cad']");
		if (cadRadio && cadPoints.length > 0) cadRadio.checked = true;
		setTool("SELECT_POINT");
	});
	btnSelectarea.addEventListener("click", () => {
		const gbrRadio = document.querySelector("input[name='select-point'][value='gbr']");
		if (gbrRadio) gbrRadio.checked = true;
		setTool("SELECT_AREA");
	});
	btnMeasure.addEventListener("click", () => setTool("MEASURE"));
	btnUnselect.addEventListener("click", () => {
		if (btnUnselect.classList.contains("not-allowed")) return;
		clearAllSelections();
		updateInfoUI();
		updateAlignmentUI();
		if (cadPoints.length > 0) updateCadList();
		requestAnimationFrame(draw);
	});
	btnMovetozero.addEventListener("click", () => {
		if (btnMovetozero.classList.contains("not-allowed")) return;
		if (!currentSelectedBounds) return;
		const dx = -currentSelectedBounds.minX;
		const dy = -currentSelectedBounds.minY;
		shiftGerberLayers(dx, dy);
		if (selectedGbrPoint) updateAlignmentUI();
		fitView();
	});
	// Xoay toàn bộ Gerber +90 độ (ngược chiều kim đồng hồ) quanh gốc (0, 0)
	function rotatePoint90CCW(pt) {
		const oldX = pt.x;
		pt.x = -pt.y;
		pt.y = oldX;
	}
	function rotateGerber90() {
		if (layers.length === 0) return;
		layers.forEach(l => {
			l.items.forEach(it => {
				if (it.type === "pad") {
					const oldX = it.x;
					it.x = -it.y;
					it.y = oldX;
					if ((it.shape === "R" || it.shape === "O") && it.dims && it.dims.length >= 2) {
						const tmp = it.dims[0];
						it.dims[0] = it.dims[1];
						it.dims[1] = tmp;
					}
					if (it.shape === "MACRO" && it.primitives) {
						it.primitives.forEach(p => {
							if (p.type === "circle" || p.type === "rect") {
								const ocx = p.cx;
								p.cx = -p.cy;
								p.cy = ocx;
								if (p.type === "rect") {
									const tw = p.w;
									p.w = p.h;
									p.h = tw;
								}
							} else {
								p.rot = ((p.rot || 0) + 90) % 360;
							}
						});
					}
				} else if (it.type === "line") {
					const ox1 = it.x1, ox2 = it.x2;
					it.x1 = -it.y1;
					it.y1 = ox1;
					it.x2 = -it.y2;
					it.y2 = ox2;
				} else if (it.type === "region" && it.contours) {
					it.contours.forEach(c => c.forEach(rotatePoint90CCW));
				}
			});
		});
		if (currentSelectedBounds) {
			const { minX, maxX, minY, maxY } = currentSelectedBounds;
			currentSelectedBounds = {
				minX: -maxY,
				maxX: -minY,
				minY: minX,
				maxY: maxX
			};
			if (boxStartWorld && boxEndWorld) {
				rotatePoint90CCW(boxStartWorld);
				rotatePoint90CCW(boxEndWorld);
			}
			if (calculatedCentroid) rotatePoint90CCW(calculatedCentroid);
		}
		if (selectedGbrPoint) rotatePoint90CCW(selectedGbrPoint);
		updateAlignmentUI();
		updateInfoUI();
		requestAnimationFrame(draw);
	}
	if (btnRotate) {
		btnRotate.addEventListener("click", () => {
			if (btnRotate.classList.contains("not-allowed") || layers.length === 0) return;
			rotateGerber90();
		});
	}
	// RENDER ĐỒ HỌA TRÊN CANVAS
	function draw() {
		ctx.clearRect(0, 0, canvas.width, canvas.height);
		if (displayGrid.checked) drawGrid();
		if (displayOrigin.checked) drawOrigin();
		if (carrierRect) drawCarrier();
		ctx.save();
		ctx.translate(canvas.width / 2 + panX, canvas.height / 2 + panY);
		ctx.scale(zoom, -zoom);
		layers.forEach(layer => {
			if (!layer.visible) return;
			ctx.fillStyle = layer.color;
			ctx.strokeStyle = layer.color;
			layer.items.forEach(item => {
				if (item.type === "line" && displayTracks.checked) {
					ctx.lineWidth = item.width || 0.1;
					ctx.lineCap = "round";
					ctx.beginPath();
					ctx.moveTo(item.x1, item.y1);
					ctx.lineTo(item.x2, item.y2);
					ctx.stroke();
				} else if (item.type === "pad" && displayPads.checked) {
					drawPadShape(ctx, item);
				} else if (item.type === "region" && displayRegions.checked) {
					ctx.beginPath();
					item.contours.forEach(contour => {
						contour.forEach((pt, i) => {
							if (i === 0) ctx.moveTo(pt.x, pt.y);
							else ctx.lineTo(pt.x, pt.y);
						});
						ctx.closePath();
					});
					ctx.fill("evenodd");
				}
			});
		});
		ctx.restore();
		if (cadVisible && cadPoints.length > 0) {
			drawCadPoints();
		}
		drawOverlay();
	}
	function drawCadPoints() {
		const showLabels = zoom > 18 || cadPoints.length <= 150;
		const r = Math.max(3, Math.min(6, zoom * 0.35));
		ctx.save();
		ctx.strokeStyle = cadColor;
		ctx.fillStyle = cadColor;
		ctx.lineWidth = 1.25;
		ctx.font = "10px Consolas, monospace";
		ctx.textBaseline = "bottom";
		for (let i = 0; i < cadPoints.length; i++) {
			const pt = cadPoints[i];
			const s = worldToScreen(pt.x, pt.y);
			if (s.x < -20 || s.x > canvas.width + 20 || s.y < -20 || s.y > canvas.height + 20) continue;
			// Vẽ hình chữ thập & chấm tâm
			ctx.beginPath();
			ctx.moveTo(s.x - r, s.y);
			ctx.lineTo(s.x + r, s.y);
			ctx.moveTo(s.x, s.y - r);
			ctx.lineTo(s.x, s.y + r);
			ctx.stroke();
			ctx.beginPath();
			ctx.arc(s.x, s.y, 2, 0, Math.PI * 2);
			ctx.fill();
			if (showLabels) {
				ctx.fillText(pt.ref, s.x + r + 2, s.y - 1);
			}
		}
		ctx.restore();
	}
	function drawPadShape(ctx, pad) {
		const { shape, dims, x, y, primitives } = pad;
		if (shape === "MACRO" && primitives && primitives.length > 0) {
			ctx.save();
			ctx.translate(x, y);
			primitives.forEach(p => {
				ctx.save();
				if (p.rot) ctx.rotate((p.rot * Math.PI) / 180);
				if (p.type === "circle") {
					ctx.beginPath();
					ctx.arc(p.cx, p.cy, p.diam / 2, 0, Math.PI * 2);
					ctx.fill();
				} else if (p.type === "line") {
					ctx.lineWidth = p.width;
					ctx.lineCap = "butt";
					ctx.beginPath();
					ctx.moveTo(p.x1, p.y1);
					ctx.lineTo(p.x2, p.y2);
					ctx.stroke();
				} else if (p.type === "rect") {
					ctx.save();
					ctx.translate(p.cx, p.cy);
					ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
					ctx.restore();
				} else if (p.type === "polygon" && p.points) {
					ctx.beginPath();
					p.points.forEach((pt, i) => {
						if (i === 0) ctx.moveTo(pt.x, pt.y);
						else ctx.lineTo(pt.x, pt.y);
					});
					ctx.closePath();
					ctx.fill();
				}
				ctx.restore();
			});
			ctx.restore();
			return;
		}
		ctx.beginPath();
		const w = (dims && dims[0]) ? dims[0] : 0.2;
		if (shape === "C") {
			ctx.arc(x, y, w / 2, 0, Math.PI * 2);
			ctx.fill();
		} else if (shape === "R") {
			const h = (dims && dims[1]) ? dims[1] : w;
			ctx.fillRect(x - w / 2, y - h / 2, w, h);
		} else if (shape === "O") {
			const h = (dims && dims[1]) ? dims[1] : w;
			if (w > h) {
				const r = h / 2;
				ctx.arc(x - w / 2 + r, y, r, Math.PI / 2, Math.PI * 1.5);
				ctx.arc(x + w / 2 - r, y, r, Math.PI * 1.5, Math.PI / 2);
			} else {
				const r = w / 2;
				ctx.arc(x, y - h / 2 + r, r, Math.PI, 0);
				ctx.arc(x, y + h / 2 - r, r, 0, Math.PI);
			}
			ctx.closePath();
			ctx.fill();
		} else {
			ctx.arc(x, y, w / 2, 0, Math.PI * 2);
			ctx.fill();
		}
	}
	function drawGrid() {
		ctx.strokeStyle = "#101214";
		ctx.lineWidth = 1;
		let step = 1;
		if (zoom < 5) step = 10;
		if (zoom > 50) step = 0.5;
		const minWorld = screenToWorld(0, canvas.height);
		const maxWorld = screenToWorld(canvas.width, 0);
		const startX = Math.floor(minWorld.x / step) * step;
		const endX = Math.ceil(maxWorld.x / step) * step;
		const startY = Math.floor(minWorld.y / step) * step;
		const endY = Math.ceil(maxWorld.y / step) * step;
		ctx.beginPath();
		for (let x = startX; x <= endX; x += step) {
			const s = worldToScreen(x, 0);
			ctx.moveTo(s.x, 0);
			ctx.lineTo(s.x, canvas.height);
		}
		for (let y = startY; y <= endY; y += step) {
			const s = worldToScreen(0, y);
			ctx.moveTo(0, s.y);
			ctx.lineTo(canvas.width, s.y);
		}
		ctx.stroke();
	}
	function drawOrigin() {
		const originS = worldToScreen(0, 0);
		ctx.strokeStyle = "#171a1c";
		ctx.lineWidth = 1;
		ctx.beginPath();
		ctx.moveTo(0, originS.y);
		ctx.lineTo(canvas.width, originS.y);
		ctx.stroke();
		ctx.strokeStyle = "#171a1c";
		ctx.beginPath();
		ctx.moveTo(originS.x, 0);
		ctx.lineTo(originS.x, canvas.height);
		ctx.stroke();
	}
	function drawCarrier() {
		if (!carrierRect) return;
		const p0 = worldToScreen(0, 0);
		const p1 = worldToScreen(carrierRect.width, carrierRect.height);
		const rx = Math.min(p0.x, p1.x);
		const ry = Math.min(p0.y, p1.y);
		const rw = Math.abs(p1.x - p0.x);
		const rh = Math.abs(p1.y - p0.y);
		ctx.save();
		ctx.fillStyle = "rgba(210, 145, 75, 0.08)";
		ctx.fillRect(rx, ry, rw, rh);
		ctx.strokeStyle = "rgba(210, 145, 75, 0.9)";
		ctx.lineWidth = 2;
		ctx.setLineDash([8, 5]);
		ctx.strokeRect(rx, ry, rw, rh);
		ctx.setLineDash([]);
		// Nhãn kích thước carrier & dấu gốc (0, 0)
		ctx.font = "bold 11px Consolas, monospace";
		ctx.fillStyle = "rgba(210, 145, 75, 0.95)";
		ctx.textBaseline = "bottom";
		ctx.fillText(`Carrier: ${formatUnitVal(carrierRect.width)} x ${formatUnitVal(carrierRect.height)}`, rx + 4, ry - 4);
		ctx.restore();
	}
	function drawCenterMarker(x, y, labelColor = "rgba(38, 127, 217, 1)", tagText = "") {
		const s = worldToScreen(x, y);
		ctx.save();
		ctx.strokeStyle = labelColor;
		ctx.lineWidth = 1.5;
		ctx.setLineDash([3, 3]);
		ctx.beginPath();
		ctx.arc(s.x, s.y, 10, 0, Math.PI * 2);
		ctx.stroke();
		ctx.setLineDash([]);
		ctx.beginPath();
		ctx.moveTo(s.x - 7, s.y);
		ctx.lineTo(s.x + 7, s.y);
		ctx.moveTo(s.x, s.y - 7);
		ctx.lineTo(s.x, s.y + 7);
		ctx.stroke();
		if (tagText) {
			ctx.font = "bold 11px Consolas, monospace";
			ctx.fillStyle = labelColor;
			ctx.fillText(tagText, s.x + 13, s.y - 8);
		}
		ctx.restore();
	}
	function drawOverlay() {
		const mode = getSelectPointMode();
		if (activeTool === "SELECT_POINT") {
			if (mode === "cad") {
				const nearestCad = findNearestCadPoint(mouseWorld.x, mouseWorld.y);
				if (nearestCad) {
					const s = worldToScreen(nearestCad.x, nearestCad.y);
					ctx.strokeStyle = "#ff9933";
					ctx.lineWidth = 2;
					ctx.beginPath();
					ctx.arc(s.x, s.y, 10, 0, Math.PI * 2);
					ctx.stroke();
				}
			} else {
				const nearest = findNearestGeometry(mouseWorld.x, mouseWorld.y);
				if (nearest.center) {
					const s = worldToScreen(nearest.center.x, nearest.center.y);
					ctx.strokeStyle = "rgba(38, 127, 217, 1)";
					ctx.lineWidth = 2;
					ctx.beginPath();
					ctx.arc(s.x, s.y, 10, 0, Math.PI * 2);
					ctx.stroke();
				}
			}
		} else if (activeTool === "MEASURE") {
			const nearest = findNearestGeometry(mouseWorld.x, mouseWorld.y);
			if (nearest.center) {
				const s = worldToScreen(nearest.center.x, nearest.center.y);
				ctx.strokeStyle = "rgba(38, 127, 217, 1)";
				ctx.lineWidth = 2;
				ctx.beginPath();
				ctx.arc(s.x, s.y, 10, 0, Math.PI * 2);
				ctx.stroke();
			}
		}
		if (boxStartWorld && boxEndWorld && (isBoxSelecting || activeTool === "SELECT_AREA")) {
			const p1 = worldToScreen(boxStartWorld.x, boxStartWorld.y);
			const p2 = worldToScreen(boxEndWorld.x, boxEndWorld.y);
			const bx = Math.min(p1.x, p2.x), by = Math.min(p1.y, p2.y);
			const bw = Math.abs(p1.x - p2.x), bh = Math.abs(p1.y - p2.y);
			ctx.strokeStyle = "rgba(38, 127, 217, 0.5)";
			ctx.lineWidth = 1.5;
			ctx.setLineDash([5, 4]);
			ctx.fillStyle = "rgba(38, 127, 217, 0.25)";
			ctx.fillRect(bx, by, bw, bh);
			ctx.strokeRect(bx, by, bw, bh);
			ctx.setLineDash([]);
		}
		// Hiển thị 2 điểm đang được bôi chọn (Gerber & CAD) và đường nối khoảng cách
		if (selectedGbrPoint) {
			drawCenterMarker(selectedGbrPoint.x, selectedGbrPoint.y, "rgba(38, 127, 217, 1)", "GBR");
		}
		if (selectedCadPoint) {
			const cadTag = selectedCadPoint.ref ? `CAD:${selectedCadPoint.ref}` : "CAD";
			drawCenterMarker(selectedCadPoint.x, selectedCadPoint.y, "#ff9933", cadTag);
		}
		if (showAlignLine && selectedGbrPoint && selectedCadPoint) {
			const p1 = worldToScreen(selectedGbrPoint.x, selectedGbrPoint.y);
			const p2 = worldToScreen(selectedCadPoint.x, selectedCadPoint.y);
			ctx.save();
			ctx.strokeStyle = "#40bf6a";
			ctx.lineWidth = 1.5;
			ctx.setLineDash([6, 4]);
			ctx.beginPath();
			ctx.moveTo(p1.x, p1.y);
			ctx.lineTo(p2.x, p2.y);
			ctx.stroke();
			ctx.setLineDash([]);
			const dx = selectedCadPoint.x - selectedGbrPoint.x;
			const dy = selectedCadPoint.y - selectedGbrPoint.y;
			const midX = (p1.x + p2.x) / 2;
			const midY = (p1.y + p2.y) / 2;
			ctx.font = "bold 11px Consolas, monospace";
			ctx.fillStyle = "#40bf6a";
			ctx.fillText(`ΔX:${formatUnitVal(dx)} ΔY:${formatUnitVal(dy)}`, midX + 6, midY - 6);
			ctx.restore();
		}
		if (activeTool === "SELECT_POINT" && pinnedPoint && !selectedGbrPoint && !selectedCadPoint) {
			drawCenterMarker(pinnedPoint.x, pinnedPoint.y, "rgba(38, 127, 217, 1)");
		} else if (activeTool === "SELECT_AREA" && currentSelectedBounds && !selectedGbrPoint) {
			const cx = (currentSelectedBounds.minX + currentSelectedBounds.maxX) / 2;
			const cy = (currentSelectedBounds.minY + currentSelectedBounds.maxY) / 2;
			drawCenterMarker(cx, cy, "rgba(38, 127, 217, 1)");
		}
		if (activeTool === "MEASURE" && measureStart) {
			const nearest = findNearestGeometry(mouseWorld.x, mouseWorld.y);
			const targetEnd = measureEnd || (nearest.center ? nearest.center : {
				x: mouseWorld.x,
				y: mouseWorld.y
			});
			const p1 = worldToScreen(measureStart.x, measureStart.y);
			const p2 = worldToScreen(targetEnd.x, targetEnd.y);
			ctx.strokeStyle = "rgba(38, 127, 217, 1)";
			ctx.lineWidth = 2;
			ctx.setLineDash([5, 4]);
			ctx.beginPath();
			ctx.moveTo(p1.x, p1.y);
			ctx.lineTo(p2.x, p2.y);
			ctx.stroke();
			ctx.setLineDash([]);
			[p1, p2].forEach(p => {
				ctx.fillStyle = "rgba(38, 127, 217, 1)";
				ctx.beginPath();
				ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
				ctx.fill();
			});
			const midX = (measureStart.x + targetEnd.x) / 2;
			const midY = (measureStart.y + targetEnd.y) / 2;
			drawCenterMarker(midX, midY, "rgba(38, 127, 217, 1)");
		}
	}
	// TƯƠNG TÁC CHUỘT VÀ SỰ KIỆN CANVAS
	canvas.addEventListener("mousedown", (e) => {
		if (e.button !== 0) return;
		isDragging = true;
		dragStartX = e.clientX;
		dragStartY = e.clientY;
		const rect = canvas.getBoundingClientRect();
		const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
		if (activeTool === "SELECT_AREA") {
			isBoxSelecting = true;
			boxStartWorld = screenToWorld(sx, sy);
			boxEndWorld = { ...boxStartWorld };
			selectedGeometries = [];
			calculatedCentroid = null;
			currentSelectedBounds = null;
			btnMovetozero.classList.add("not-allowed");
			updateCenterCarrierState();
		}
	});
	canvas.addEventListener("mousemove", (e) => {
		const rect = canvas.getBoundingClientRect();
		const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
		mouseWorld = screenToWorld(sx, sy);
		if (isDragging) {
			if (activeTool === "MOVE") {
				panX += (e.clientX - dragStartX);
				panY += (e.clientY - dragStartY);
				dragStartX = e.clientX;
				dragStartY = e.clientY;
			} else if (activeTool === "SELECT_AREA" && isBoxSelecting) {
				boxEndWorld = mouseWorld;
			}
		}
		realtimeX.textContent = formatUnitVal(mouseWorld.x);
		realtimeY.textContent = formatUnitVal(mouseWorld.y);
		updateInfoUI();
		requestAnimationFrame(draw);
	});
	canvas.addEventListener("mouseup", (e) => {
		if (e.button !== 0) return;
		const rect = canvas.getBoundingClientRect();
		const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
		const distDragged = Math.hypot(e.clientX - dragStartX, e.clientY - dragStartY);
		if (activeTool === "SELECT_AREA" && isBoxSelecting) {
			isBoxSelecting = false;
			calculateAreaSelection();
		} else if (distDragged < 5) {
			handleCanvasClick(screenToWorld(sx, sy));
		}
		isDragging = false;
	});
	function handleCanvasClick(worldPt) {
		if (activeTool === "SELECT_POINT") {
			const mode = getSelectPointMode();
			if (mode === "cad") {
				const nearestCad = findNearestCadPoint(worldPt.x, worldPt.y);
				if (nearestCad) {
					selectedCadPoint = { x: nearestCad.x, y: nearestCad.y, ref: nearestCad.ref };
				} else {
					selectedCadPoint = { x: worldPt.x, y: worldPt.y, ref: "" };
				}
				pinnedPoint = { x: selectedCadPoint.x, y: selectedCadPoint.y };
				if (cadPoints.length > 0) updateCadList();
			} else {
				const nearest = findNearestGeometry(worldPt.x, worldPt.y);
				selectedGbrPoint = nearest.center ? {
					x: nearest.center.x,
					y: nearest.center.y
				} : {
					x: worldPt.x,
					y: worldPt.y
				};
				pinnedPoint = { x: selectedGbrPoint.x, y: selectedGbrPoint.y };
			}
			updateAlignmentUI();
		} else if (activeTool === "MEASURE") {
			const nearest = findNearestGeometry(worldPt.x, worldPt.y);
			const targetObj = nearest.center ? nearest.center : {
				x: worldPt.x,
				y: worldPt.y
			};
			if (!measureStart || (measureStart && measureEnd)) {
				measureStart = targetObj;
				measureEnd = null;
			} else {
				measureEnd = targetObj;
			}
		}
		updateInfoUI();
		requestAnimationFrame(draw);
	}
	function calculateAreaSelection() {
		if (!boxStartWorld || !boxEndWorld) return;
		const selMinX = Math.min(boxStartWorld.x, boxEndWorld.x);
		const selMaxX = Math.max(boxStartWorld.x, boxEndWorld.x);
		const selMinY = Math.min(boxStartWorld.y, boxEndWorld.y);
		const selMaxY = Math.max(boxStartWorld.y, boxEndWorld.y);
		selectedGeometries = [];
		let tightMinX = Infinity, tightMaxX = -Infinity;
		let tightMinY = Infinity, tightMaxY = -Infinity;
		layers.forEach(layer => {
			if (!layer.visible) return;
			layer.items.forEach(item => {
				if (!isItemVisible(item)) return;
				const center = getGeometryCenter(item);
				if (center && center.x >= selMinX && center.x <= selMaxX && center.y >= selMinY && center.y <= selMaxY) {
					selectedGeometries.push(center);
					const bbox = getItemBoundingBox(item);
					if (bbox) {
						if (bbox.minX < tightMinX) tightMinX = bbox.minX;
						if (bbox.maxX > tightMaxX) tightMaxX = bbox.maxX;
						if (bbox.minY < tightMinY) tightMinY = bbox.minY;
						if (bbox.maxY > tightMaxY) tightMaxY = bbox.maxY;
					}
				}
			});
		});
		if (selectedGeometries.length > 0) {
			currentSelectedBounds = {
				minX: tightMinX,
				maxX: tightMaxX,
				minY: tightMinY,
				maxY: tightMaxY
			};
			boxStartWorld = {
				x: tightMinX,
				y: tightMinY
			};
			boxEndWorld = {
				x: tightMaxX,
				y: tightMaxY
			};
			btnMovetozero.classList.remove("not-allowed");
			updateCenterCarrierState();
			// Gán tâm vùng chọn (giữa 2 chân linh kiện) làm điểm gốc Gerber
			if (getSelectPointMode() === "gbr") {
				const cx = (tightMinX + tightMaxX) / 2;
				const cy = (tightMinY + tightMaxY) / 2;
				selectedGbrPoint = { x: cx, y: cy };
				updateAlignmentUI();
			}
		} else {
			currentSelectedBounds = null;
			btnMovetozero.classList.add("not-allowed");
			updateCenterCarrierState();
			if (getSelectPointMode() === "gbr") {
				selectedGbrPoint = null;
				showAlignLine = false;
				updateAlignmentUI();
			}
		}
		updateInfoUI();
		requestAnimationFrame(draw);
	}
	function updateInfoUI() {
		if (activeTool === "SELECT_POINT") {
			if (pinnedPoint) {
				pointX.textContent = formatUnitVal(pinnedPoint.x);
				pointY.textContent = formatUnitVal(pinnedPoint.y);
				pointW.textContent = "0" + UNITS[currentUnit].label;
				pointH.textContent = "0" + UNITS[currentUnit].label;
			} else {
				pointX.textContent = formatUnitVal(0);
				pointY.textContent = formatUnitVal(0);
				pointW.textContent = formatUnitVal(0);
				pointH.textContent = formatUnitVal(0);
			}
		} else if (activeTool === "SELECT_AREA") {
			if (currentSelectedBounds) {
				const cx = (currentSelectedBounds.minX + currentSelectedBounds.maxX) / 2;
				const cy = (currentSelectedBounds.minY + currentSelectedBounds.maxY) / 2;
				const w = currentSelectedBounds.maxX - currentSelectedBounds.minX;
				const h = currentSelectedBounds.maxY - currentSelectedBounds.minY;
				pointX.textContent = formatUnitVal(cx);
				pointY.textContent = formatUnitVal(cy);
				pointW.textContent = formatUnitVal(w);
				pointH.textContent = formatUnitVal(h);
			} else {
				pointX.textContent = formatUnitVal(0);
				pointY.textContent = formatUnitVal(0);
				pointW.textContent = formatUnitVal(0);
				pointH.textContent = formatUnitVal(0);
			}
		} else if (activeTool === "MEASURE") {
			if (measureStart) {
				measureX1.textContent = formatUnitVal(measureStart.x);
				measureY1.textContent = formatUnitVal(measureStart.y);
				const targetEnd = measureEnd || (findNearestGeometry(mouseWorld.x, mouseWorld.y).center || mouseWorld);
				measureX2.textContent = formatUnitVal(targetEnd.x);
				measureY2.textContent = formatUnitVal(targetEnd.y);
				const dist = Math.hypot(targetEnd.x - measureStart.x, targetEnd.y - measureStart.y);
				measureW.textContent = formatUnitVal(dist);
			} else {
				measureX1.textContent = formatUnitVal(0);
				measureY1.textContent = formatUnitVal(0);
				measureX2.textContent = formatUnitVal(0);
				measureY2.textContent = formatUnitVal(0);
				measureW.textContent = formatUnitVal(0);
			}
		}
	}
	// ZOOM VÀ ĐƠN VỊ ĐO (DROPDOWN INTEGRATION)
	canvas.addEventListener("wheel", (e) => {
		e.preventDefault();
		const rect = canvas.getBoundingClientRect();
		const mouseX = e.clientX - rect.left, mouseY = e.clientY - rect.top;
		const zoomFactor = e.deltaY < 0 ? 1.15 : 0.85;
		const newZoom = Math.max(0.01, Math.min(1000, zoom * zoomFactor));
		panX = mouseX - canvas.width / 2 - (mouseX - canvas.width / 2 - panX) * (newZoom / zoom);
		panY = mouseY - canvas.height / 2 - (mouseY - canvas.height / 2 - panY) * (newZoom / zoom);
		zoom = newZoom;
		updateZoomLabel();
		requestAnimationFrame(draw);
	}, {
		passive: false
	});
	function updateZoomLabel() {
		const zoomBtn = document.querySelector(".option-zoom .option-select");
		if (zoomBtn) {
			const pct = Math.round((zoom / SCREEN_PHYSICAL_PX_PER_MM) * 100);
			zoomBtn.textContent = `${pct}%`;
		}
	}
	function initDropdowns() {
		const dropdowns = document.querySelectorAll(".option-select-list");
		dropdowns.forEach(container => {
			const selectBtn = container.querySelector(".toggle-dropdown");
			const optionsList = container.querySelector(".option-list");
			const items = container.querySelectorAll(".option-list span");
			if (!selectBtn || !optionsList) return;
			selectBtn.addEventListener("click", (e) => {
				e.stopPropagation();
				document.querySelectorAll(".option-list").forEach(list => {
					if (list !== optionsList) list.classList.remove("is-open");
				});
				optionsList.classList.toggle("is-open");
			});
			items.forEach(item => {
				item.addEventListener("click", () => {
					const value = item.getAttribute("data-value");
					selectBtn.textContent = item.textContent;
					optionsList.classList.remove("is-open");
					if (container.classList.contains("option-unit")) {
						if (UNITS[value]) {
							currentUnit = value;
							updateInfoUI();
							updateAlignmentUI();
							if (cadPoints.length > 0) updateCadList();
							requestAnimationFrame(draw);
						}
					}
					if (container.classList.contains("option-zoom")) {
						const pct = parseFloat(value);
						if (!isNaN(pct)) {
							const factor = pct / 100;
							const bbox = getOverallBoundingBox();
							const cx = bbox ? (bbox.minX + bbox.maxX) / 2 : 0;
							const cy = bbox ? (bbox.minY + bbox.maxY) / 2 : 0;
							zoom = SCREEN_PHYSICAL_PX_PER_MM * (factor === 0 ? 0.01 : factor);
							panX = -cx * zoom;
							panY = cy * zoom;
							requestAnimationFrame(draw);
						}
					}
				});
			});
		});
		document.addEventListener("click", () => {
			document.querySelectorAll(".option-list").forEach(list => list.classList.remove("is-open"));
		});
	}
	// Lắng nghe sự thay đổi của Settings Checkbox
	[displayGrid, displayOrigin, displayPads, displayTracks, displayRegions].forEach(chk => {
		chk.addEventListener("change", () => {
			if (activeTool === "SELECT_AREA" && currentSelectedBounds) {
				calculateAreaSelection();
			}
			requestAnimationFrame(draw);
		});
	});
	// Bắt đầu khởi chạy Engine
	initDropdowns();
	resizeCanvas();
	setTool("MOVE");
});