var SQLVGraphFrontend = (function () {
'use strict';

/**
 * @typedef {{
 *     table: !Table,
 *     index: !number,
 *     x: !number,
 *     y: !number,
 *     vx: !number,
 *     vy: !number,
 *     radius: !number,
 *     labelWidth: !number,
 *     collisionRadius: !number,
 *     selfRelationships: !Array<!Relationship>,
 *     incomingCount: !number,
 *     outgoingCount: !number,
 *     depth: !number,
 *     componentIndex: !number
 * }} GraphNode
 */

/**
 * @typedef {{
 *     source: !GraphNode,
 *     target: !GraphNode,
 *     relationships: !Array<!Relationship>,
 *     index: !number,
 *     preferredLength: !number
 * }} GraphEdge
 */

/**
 * @typedef {{
 *     nodes: !Array<!GraphNode>,
 *     edges: !Array<!GraphEdge>,
 *     root: !GraphNode,
 *     centerX: !number,
 *     centerY: !number,
 *     radius: !number
 * }} GraphComponent
 */

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const GRAPH_CONTAINER = document.getElementById('graph-frontend');
const GRAPH_SVG = document.getElementById('database-graph');
const GRAPH_WORLD = document.getElementById('graph-world');
const GRAPH_SELECTION = document.getElementById('graph-selection');
const RESET_VIEW_BUTTON = document.getElementById('graph-reset-view');
const MAX_TABLE_LABEL_SCALE = 2;
const MIN_CONSTRAINT_LABEL_ZOOM = 0.8;

/** @type {?Array<!number>} */
let initialViewBox = null;
/** @type {?Element} */
let selectedElement = null;
/** @type {?Object} */
let panGesture = null;
/** @type {!Array<!GraphNode>} */
let renderedNodes = [];
/** @type {!Array<!GraphEdge>} */
let renderedEdges = [];
/** @type {!Array<{element: !SVGGElement, y: !number}>} */
let tableLabelGroups = [];
/** @type {!Array<{element: !SVGGElement, x: !number, y: !number}>} */
let constraintLabelGroups = [];

GRAPH_SVG.addEventListener('pointerdown', beginPan);
GRAPH_SVG.addEventListener('pointermove', continuePan);
GRAPH_SVG.addEventListener('pointerup', endPan);
GRAPH_SVG.addEventListener('pointercancel', endPan);
GRAPH_SVG.addEventListener('wheel', zoomAtPointer, { passive: false });
GRAPH_SVG.addEventListener('click', selectFromClick);
GRAPH_SVG.addEventListener('keydown', selectFromKeyboard);
RESET_VIEW_BUTTON.addEventListener('click', resetView);

/**
 * Render the database as a force-directed, interactive SVG graph.
 * @param {!Database} database database to visualize
 * @returns {!Promise<void>} resolves after layout and rendering finish
 */
async function renderGraphFrontend(database) {
    GRAPH_CONTAINER.hidden = false;
    GRAPH_WORLD.replaceChildren();
    GRAPH_SELECTION.textContent = `Arranging ${database.tables.size} tables...`;
    RESET_VIEW_BUTTON.disabled = true;
    selectedElement = null;
    initialViewBox = null;
    tableLabelGroups = [];
    constraintLabelGroups = [];

    const graph = createGraph(database);
    const components = createComponents(graph.nodes, graph.edges);
    initializePositions(components);
    await simulateLayout(components);

    renderedNodes = graph.nodes;
    renderedEdges = graph.edges;
    drawGraph(graph.nodes, graph.edges);
    setInitialViewBox(graph.nodes, graph.edges);
    GRAPH_SELECTION.textContent = 'Select a table or relationship to inspect it.';
    RESET_VIEW_BUTTON.disabled = false;
}

/**
 * Create graph nodes and combine parallel constraints into shared edges.
 * @param {!Database} database database to visualize
 * @returns {{nodes: !Array<!GraphNode>, edges: !Array<!GraphEdge>}} graph elements
 */
function createGraph(database) {
    const nodes = Array.from(database.tables.values(), (table, index) => {
        const labelWidth = Math.max(52, table.name.length * 7.5 + 20);
        return {
            table,
            index,
            x: 0,
            y: 0,
            vx: 0,
            vy: 0,
            radius: 12,
            labelWidth,
            collisionRadius: Math.max(34, labelWidth / 2 + 12),
            selfRelationships: [],
            incomingCount: 0,
            outgoingCount: 0,
            depth: 0,
            componentIndex: -1
        };
    });
    const nodeByTable = new Map(nodes.map((node) => [node.table, node]));
    const edgesByKey = new Map();

    for (const relationship of database.relationships) {
        const source = nodeByTable.get(relationship.pkTable);
        const target = nodeByTable.get(relationship.fkTable);
        if (source === undefined || target === undefined) {
            throw new Error('A constraint refers to a table that is missing from the database.');
        }

        source.outgoingCount += 1;
        target.incomingCount += 1;
        if (source === target) {
            source.selfRelationships.push(relationship);
            continue;
        }

        const key = `${source.index}:${target.index}`;
        let edge = edgesByKey.get(key);
        if (edge === undefined) {
            edge = {
                source,
                target,
                relationships: [],
                index: edgesByKey.size,
                preferredLength: 0
            };
            edgesByKey.set(key, edge);
        }
        edge.relationships.push(relationship);
    }

    const edges = Array.from(edgesByKey.values());
    for (const edge of edges) {
        edge.preferredLength = 180 + Math.min(180, (edge.relationships.length - 1) * 16);
    }

    return { nodes, edges };
}

/**
 * Split the graph into connected components and choose a high-degree root for each.
 * @param {!Array<!GraphNode>} nodes graph nodes
 * @param {!Array<!GraphEdge>} edges graph edges
 * @returns {!Array<!GraphComponent>} connected components
 */
function createComponents(nodes, edges) {
    const adjacency = nodes.map(() => new Set());
    const outgoingConstraintCount = nodes.map(() => 0);
    for (const edge of edges) {
        adjacency[edge.source.index].add(edge.target.index);
        adjacency[edge.target.index].add(edge.source.index);
        outgoingConstraintCount[edge.source.index] += edge.relationships.length;
    }

    const visited = new Set();
    const components = [];
    for (const startNode of nodes) {
        if (visited.has(startNode.index)) {
            continue;
        }

        const indices = [];
        const queue = [startNode.index];
        visited.add(startNode.index);
        for (let queueIndex = 0; queueIndex < queue.length; queueIndex += 1) {
            const nodeIndex = queue[queueIndex];
            indices.push(nodeIndex);
            for (const neighborIndex of adjacency[nodeIndex]) {
                if (!visited.has(neighborIndex)) {
                    visited.add(neighborIndex);
                    queue.push(neighborIndex);
                }
            }
        }

        const componentNodes = indices.map((index) => nodes[index]);
        const root = componentNodes.reduce((best, candidate) => {
            const bestOutgoing = outgoingConstraintCount[best.index];
            const candidateOutgoing = outgoingConstraintCount[candidate.index];
            const bestDegree = adjacency[best.index].size;
            const candidateDegree = adjacency[candidate.index].size;
            return candidateOutgoing > bestOutgoing
                || (candidateOutgoing === bestOutgoing && candidateDegree > bestDegree)
                || (candidateOutgoing === bestOutgoing
                    && candidateDegree === bestDegree
                    && candidate.table.name.localeCompare(best.table.name) < 0)
                ? candidate
                : best;
        });
        const depths = new Map([[root.index, 0]]);
        const depthQueue = [root.index];
        for (let queueIndex = 0; queueIndex < depthQueue.length; queueIndex += 1) {
            const nodeIndex = depthQueue[queueIndex];
            for (const neighborIndex of adjacency[nodeIndex]) {
                if (!depths.has(neighborIndex)) {
                    depths.set(neighborIndex, depths.get(nodeIndex) + 1);
                    depthQueue.push(neighborIndex);
                }
            }
        }

        const component = {
            nodes: componentNodes,
            edges: [],
            root,
            centerX: 0,
            centerY: 0,
            radius: 0
        };
        component.nodes.forEach((node) => {
            node.depth = depths.get(node.index);
            node.componentIndex = components.length;
        });
        components.push(component);
    }

    for (const edge of edges) {
        components[edge.source.componentIndex].edges.push(edge);
    }

    return components;
}

/**
 * Place components on radial rings before force relaxation.
 * @param {!Array<!GraphComponent>} components graph components
 * @returns {void}
 */
function initializePositions(components) {
    for (const component of components) {
        const levels = new Map();
        for (const node of component.nodes) {
            if (!levels.has(node.depth)) {
                levels.set(node.depth, []);
            }
            levels.get(node.depth).push(node);
        }

        let ringRadius = 0;
        let maxDepth = 0;
        for (const depth of levels.keys()) {
            maxDepth = Math.max(maxDepth, depth);
        }
        for (let depth = 0; depth <= maxDepth; depth += 1) {
            const levelNodes = levels.get(depth).sort((left, right) =>
                left.table.name.localeCompare(right.table.name)
            );
            if (depth === 0) {
                levelNodes[0].x = 0;
                levelNodes[0].y = 0;
                continue;
            }

            const circumference = levelNodes.reduce(
                (total, node) => total + node.collisionRadius * 2 + 36,
                0
            );
            ringRadius = Math.max(ringRadius + 170, circumference / (2 * Math.PI));
            levelNodes.forEach((node, index) => {
                const angle = (index * 2 * Math.PI) / levelNodes.length;
                node.x = Math.cos(angle) * ringRadius;
                node.y = Math.sin(angle) * ringRadius;
            });
        }

        let maxNodeRadius = 0;
        for (const node of component.nodes) {
            maxNodeRadius = Math.max(maxNodeRadius, node.collisionRadius);
        }
        component.radius = Math.max(180, ringRadius + maxNodeRadius + 90);
    }

    let cellSize = 420;
    for (const component of components) {
        cellSize = Math.max(cellSize, component.radius * 2 + 100);
    }
    const columnCount = Math.ceil(Math.sqrt(components.length));
    components.forEach((component, index) => {
        const column = index % columnCount;
        const row = Math.floor(index / columnCount);
        component.centerX = column * cellSize + cellSize / 2;
        component.centerY = row * cellSize + cellSize / 2;
        for (const node of component.nodes) {
            node.x += component.centerX;
            node.y += component.centerY;
        }
        component.root.x = component.centerX;
        component.root.y = component.centerY;
    });
}

/**
 * Relax the initial radial positions using link, repulsion, and collision forces.
 * @param {!Array<!GraphComponent>} components graph components
 * @returns {!Promise<void>} resolves after the simulation finishes
 */
async function simulateLayout(components) {
    for (const component of components) {
        const nodes = component.nodes;
        if (nodes.length < 2) {
            continue;
        }

        const localIndex = new Map(nodes.map((node, index) => [node.index, index]));
        const iterations = Math.max(24, Math.min(160, Math.floor(20000 / nodes.length)));
        for (let iteration = 0; iteration < iterations; iteration += 1) {
            const forces = nodes.map(() => ({ x: 0, y: 0 }));
            const cooling = 0.18 + 0.82 * (1 - iteration / iterations);

            for (let leftIndex = 0; leftIndex < nodes.length; leftIndex += 1) {
                const left = nodes[leftIndex];
                for (let rightIndex = leftIndex + 1; rightIndex < nodes.length; rightIndex += 1) {
                    const right = nodes[rightIndex];
                    let dx = right.x - left.x;
                    let dy = right.y - left.y;
                    let distanceSquared = dx * dx + dy * dy;
                    if (distanceSquared < 1) {
                        dx = 1;
                        dy = 0;
                        distanceSquared = 1;
                    }

                    const distance = Math.sqrt(distanceSquared);
                    const unitX = dx / distance;
                    const unitY = dy / distance;
                    const minDistance = left.collisionRadius + right.collisionRadius + 24;
                    let force = Math.min(1.2, 2200 / (distanceSquared + 1));
                    if (distance < minDistance) {
                        force += (minDistance - distance) * 0.08;
                    }

                    forces[leftIndex].x -= unitX * force;
                    forces[leftIndex].y -= unitY * force;
                    forces[rightIndex].x += unitX * force;
                    forces[rightIndex].y += unitY * force;
                }
            }

            for (const edge of component.edges) {
                const leftIndex = localIndex.get(edge.source.index);
                const rightIndex = localIndex.get(edge.target.index);
                const dx = edge.target.x - edge.source.x;
                const dy = edge.target.y - edge.source.y;
                const distance = Math.max(1, Math.hypot(dx, dy));
                const force = (distance - edge.preferredLength) * 0.0045;
                const unitX = dx / distance;
                const unitY = dy / distance;
                forces[leftIndex].x += unitX * force;
                forces[leftIndex].y += unitY * force;
                forces[rightIndex].x -= unitX * force;
                forces[rightIndex].y -= unitY * force;
            }

            for (let index = 0; index < nodes.length; index += 1) {
                const node = nodes[index];
                if (node === component.root) {
                    node.x = component.centerX;
                    node.y = component.centerY;
                    node.vx = 0;
                    node.vy = 0;
                    continue;
                }

                const dx = node.x - component.root.x;
                const dy = node.y - component.root.y;
                const distance = Math.max(1, Math.hypot(dx, dy));
                const targetDistance = node.depth * 185;
                const radialForce = (distance - targetDistance) * 0.0014;
                forces[index].x -= (dx / distance) * radialForce;
                forces[index].y -= (dy / distance) * radialForce;
                node.vx = (node.vx + forces[index].x * cooling) * 0.78;
                node.vy = (node.vy + forces[index].y * cooling) * 0.78;
                node.x += node.vx;
                node.y += node.vy;
            }

            if (iteration % 8 === 7) {
                await SQLVUtils.yieldToBrowser();
            }
        }
    }
}

/**
 * Draw all graph edges and nodes into the SVG viewport.
 * @param {!Array<!GraphNode>} nodes graph nodes
 * @param {!Array<!GraphEdge>} edges graph edges
 * @returns {void}
 */
function drawGraph(nodes, edges) {
    tableLabelGroups = [];
    constraintLabelGroups = [];
    for (const edge of edges) {
        drawEdge(edge);
    }
    for (const node of nodes) {
        drawNode(node);
    }
}

/**
 * Draw one straight segment and its PK/FK field labels.
 * @param {!GraphEdge} edge graph edge
 * @returns {void}
 */
function drawEdge(edge) {
    const dx = edge.target.x - edge.source.x;
    const dy = edge.target.y - edge.source.y;
    const distance = Math.max(1, Math.hypot(dx, dy));
    const unitX = dx / distance;
    const unitY = dy / distance;
    const startX = edge.source.x + unitX * edge.source.radius;
    const startY = edge.source.y + unitY * edge.source.radius;
    const endX = edge.target.x - unitX * edge.target.radius;
    const endY = edge.target.y - unitY * edge.target.radius;
    const midpointX = (startX + endX) / 2;
    const midpointY = (startY + endY) / 2;
    const normalX = -unitY;
    const normalY = unitX;

    const group = createSvgElement('g', {
        class: 'graph-edge',
        'data-edge-index': edge.index,
        role: 'button',
        tabindex: '0',
        'aria-label': `${edge.source.table.name} to ${edge.target.table.name}, ${edge.relationships.length} constraint${edge.relationships.length === 1 ? '' : 's'}`
    });
    const hitTarget = createSvgElement('line', {
        class: 'graph-edge-hit-target',
        x1: startX,
        y1: startY,
        x2: endX,
        y2: endY,
        'aria-hidden': 'true'
    });
    const line = createSvgElement('line', {
        class: 'graph-edge-line',
        x1: startX,
        y1: startY,
        x2: endX,
        y2: endY,
        'aria-hidden': 'true'
    });
    group.append(hitTarget, line);

    edge.relationships.forEach((relationship, index) => {
        const label = `PK: ${relationship.pkField.name} / FK: ${relationship.fkField.name}`;
        const offset = (index - (edge.relationships.length - 1) / 2) * 19;
        const x = midpointX + normalX * offset;
        const y = midpointY + normalY * offset;
        const width = Math.max(82, label.length * 6.7 + 14);
        const labelGroup = createSvgElement('g', {
            class: 'graph-edge-label-group',
            transform: `translate(${x} ${y}) scale(1)`,
            'aria-hidden': 'true'
        });
        constraintLabelGroups.push({ element: labelGroup, x, y });
        labelGroup.append(createSvgElement('rect', {
            class: 'graph-edge-label-background',
            x: -width / 2,
            y: -9,
            width,
            height: 18
        }));
        const text = createSvgElement('text', {
            class: 'graph-edge-label',
            x: 0,
            y: 0
        });
        text.textContent = label;
        labelGroup.append(text);
        group.append(labelGroup);
    });

    GRAPH_WORLD.append(group);
}

/**
 * Draw a table node with a floating label and optional self-reference marker.
 * @param {!GraphNode} node graph node
 * @returns {void}
 */
function drawNode(node) {
    const group = createSvgElement('g', {
        class: 'graph-node',
        transform: `translate(${node.x} ${node.y})`,
        'data-node-index': node.index,
        role: 'button',
        tabindex: '0',
        'aria-label': `${node.table.name}, ${node.table.fields.size} fields${node.selfRelationships.length > 0 ? ', has self-referencing constraints' : ''}`
    });
    const dot = createSvgElement('circle', {
        class: 'graph-node-dot',
        r: node.radius,
        'aria-hidden': 'true'
    });
    const labelGroup = createSvgElement('g', {
        class: 'graph-node-label-group',
        transform: `translate(0 ${-node.radius - 19}) scale(1)`,
        'aria-hidden': 'true'
    });
    tableLabelGroups.push({ element: labelGroup, y: -node.radius - 19 });
    labelGroup.append(createSvgElement('rect', {
        class: 'graph-node-label-background',
        x: -node.labelWidth / 2,
        y: -11,
        width: node.labelWidth,
        height: 22
    }));
    const label = createSvgElement('text', {
        class: 'graph-node-label',
        x: 0,
        y: 0
    });
    label.textContent = node.table.name;
    labelGroup.append(label);
    group.append(dot, labelGroup);

    if (node.selfRelationships.length > 0) {
        const icon = createSvgElement('g', {
            class: 'graph-self-reference-icon',
            transform: 'translate(0 0)',
            'aria-hidden': 'true'
        });
        const title = createSvgElement('title');
        title.textContent = `${node.selfRelationships.length} self-referencing constraint${node.selfRelationships.length === 1 ? '' : 's'}`;
        const loop = createSvgElement('path', {
            class: 'graph-self-reference',
            d: 'M 3.5 -2.5 A 4.5 4.5 0 1 1 -3 -2'
        });
        const arrow = createSvgElement('path', {
            class: 'graph-self-reference-arrow',
            d: 'M 2 -5 L 5 -4 L 4 -1 Z'
        });
        icon.append(title, loop, arrow);
        group.append(icon);
    }

    GRAPH_WORLD.append(group);
}

/**
 * Set the viewBox to fit the complete layout.
 * @param {!Array<!GraphNode>} nodes graph nodes
 * @param {!Array<!GraphEdge>} edges graph edges
 * @returns {void}
 */
function setInitialViewBox(nodes, edges) {
    let padding = 110;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const node of nodes) {
        padding = Math.max(padding, node.labelWidth / 2 + 40);
        minX = Math.min(minX, node.x);
        minY = Math.min(minY, node.y);
        maxX = Math.max(maxX, node.x);
        maxY = Math.max(maxY, node.y);
    }
    for (const edge of edges) {
        padding = Math.max(padding, edge.relationships.length * 10 + 50);
        for (const relationship of edge.relationships) {
            const label = `PK: ${relationship.pkField.name} / FK: ${relationship.fkField.name}`;
            padding = Math.max(padding, (label.length * 6.7 + 14) / 2 + 40);
        }
    }
    minX -= padding;
    minY -= padding;
    maxX += padding;
    maxY += padding;
    initialViewBox = [minX, minY, maxX - minX, maxY - minY];
    writeViewBox(initialViewBox);
    updateZoomDependentLabels();
}

/**
 * Start panning when the pointer is pressed on empty graph space.
 * @param {!PointerEvent} event pointer event
 * @returns {void}
 */
function beginPan(event) {
    if (event.button !== 0 || findInteractiveElement(event.target) !== null || initialViewBox === null) {
        return;
    }

    const [x, y, width, height] = readViewBox();
    const bounds = GRAPH_SVG.getBoundingClientRect();
    const scale = Math.min(bounds.width / width, bounds.height / height);
    if (scale <= 0) {
        return;
    }

    panGesture = {
        pointerId: event.pointerId,
        clientX: event.clientX,
        clientY: event.clientY,
        x,
        y,
        scale
    };
    GRAPH_SVG.setPointerCapture(event.pointerId);
    GRAPH_SVG.classList.add('is-panning');
}

/**
 * Pan the view while the background pointer is held.
 * @param {!PointerEvent} event pointer event
 * @returns {void}
 */
function continuePan(event) {
    if (panGesture === null || event.pointerId !== panGesture.pointerId) {
        return;
    }

    const deltaX = (event.clientX - panGesture.clientX) / panGesture.scale;
    const deltaY = (event.clientY - panGesture.clientY) / panGesture.scale;
    const [, , width, height] = readViewBox();
    writeViewBox([panGesture.x - deltaX, panGesture.y - deltaY, width, height]);
}

/**
 * End a background pan gesture.
 * @param {!PointerEvent} event pointer event
 * @returns {void}
 */
function endPan(event) {
    if (panGesture === null || event.pointerId !== panGesture.pointerId) {
        return;
    }

    if (GRAPH_SVG.hasPointerCapture(event.pointerId)) {
        GRAPH_SVG.releasePointerCapture(event.pointerId);
    }
    panGesture = null;
    GRAPH_SVG.classList.remove('is-panning');
}

/**
 * Zoom toward the pointer position.
 * @param {!WheelEvent} event wheel event
 * @returns {void}
 */
function zoomAtPointer(event) {
    if (initialViewBox === null) {
        return;
    }

    event.preventDefault();
    const point = clientPointToSvg(event.clientX, event.clientY);
    const [x, y, width, height] = readViewBox();
    const factor = Math.exp(event.deltaY * 0.001);
    const minWidth = initialViewBox[2] * 0.12;
    const maxWidth = initialViewBox[2] * 8;
    const nextWidth = Math.min(maxWidth, Math.max(minWidth, width * factor));
    const scale = nextWidth / width;
    const nextHeight = height * scale;
    writeViewBox([
        point.x - (point.x - x) * scale,
        point.y - (point.y - y) * scale,
        nextWidth,
        nextHeight
    ]);
    updateZoomDependentLabels();
}

/**
 * Select the graph object under a pointer click.
 * @param {!MouseEvent} event pointer click event
 * @returns {void}
 */
function selectFromClick(event) {
    const element = findInteractiveElement(event.target);
    if (element === null) {
        return;
    }
    selectGraphElement(element);
}

/**
 * Support Enter and Space for focused graph objects.
 * @param {!KeyboardEvent} event keyboard event
 * @returns {void}
 */
function selectFromKeyboard(event) {
    if (event.key !== 'Enter' && event.key !== ' ') {
        return;
    }
    const element = findInteractiveElement(event.target);
    if (element === null) {
        return;
    }
    event.preventDefault();
    selectGraphElement(element);
}

/**
 * Find the nearest accessible node or edge group.
 * @param {?EventTarget} target event target
 * @returns {?Element} interactive SVG group
 */
function findInteractiveElement(target) {
    return target instanceof Element ? target.closest('.graph-node, .graph-edge') : null;
}

/**
 * Highlight and describe the selected graph object.
 * @param {!Element} element selected SVG group
 * @returns {void}
 */
function selectGraphElement(element) {
    if (selectedElement !== null) {
        selectedElement.classList.remove('is-selected');
    }
    selectedElement = element;
    selectedElement.classList.add('is-selected');

    if (element.classList.contains('graph-node')) {
        showNodeDetails(renderedNodes[Number(element.getAttribute('data-node-index'))]);
    }
    else {
        showEdgeDetails(renderedEdges[Number(element.getAttribute('data-edge-index'))]);
    }
}

/**
 * Display the fields and self-referencing constraints for a table.
 * @param {!GraphNode} node selected table node
 * @returns {void}
 */
function showNodeDetails(node) {
    const heading = document.createElement('h3');
    heading.textContent = node.table.name;
    const summary = document.createElement('p');
    summary.textContent = `${node.table.fields.size} fields; ${node.incomingCount} incoming and ${node.outgoingCount} outgoing constraints.`;
    GRAPH_SELECTION.replaceChildren(heading, summary);

    const fields = document.createElement('ul');
    for (const field of node.table.fields.values()) {
        const item = document.createElement('li');
        const roles = field.constraintTypes.map((type) => type.toUpperCase()).join(', ');
        item.textContent = roles === '' ? field.name : `${field.name} (${roles})`;
        fields.append(item);
    }
    GRAPH_SELECTION.append(fields);

    if (node.selfRelationships.length > 0) {
        const selfReferences = document.createElement('p');
        selfReferences.textContent = `Self-referencing constraints: ${node.selfRelationships.map((relationship) => relationship.name || `${relationship.pkField.name} -> ${relationship.fkField.name}`).join(', ')}.`;
        GRAPH_SELECTION.append(selfReferences);
    }
}

/**
 * Display every constraint represented by a combined edge.
 * @param {!GraphEdge} edge selected graph edge
 * @returns {void}
 */
function showEdgeDetails(edge) {
    const heading = document.createElement('h3');
    heading.textContent = `${edge.source.table.name} -> ${edge.target.table.name}`;
    const summary = document.createElement('p');
    summary.textContent = `${edge.relationships.length} constraint${edge.relationships.length === 1 ? '' : 's'} shown as one segment.`;
    const constraints = document.createElement('ul');
    for (const relationship of edge.relationships) {
        const item = document.createElement('li');
        const name = relationship.name === '' ? '' : `${relationship.name}: `;
        item.textContent = `${name}PK ${relationship.pkField.name} -> FK ${relationship.fkField.name}`;
        constraints.append(item);
    }
    GRAPH_SELECTION.replaceChildren(heading, summary, constraints);
}

/**
 * Reset pan and zoom to the full graph.
 * @returns {void}
 */
function resetView() {
    if (initialViewBox !== null) {
        writeViewBox(initialViewBox);
        updateZoomDependentLabels();
    }
}

/**
 * Keep labels readable while zooming in and bound their relative size when zooming out.
 * @returns {void}
 */
function updateZoomDependentLabels() {
    if (initialViewBox === null) {
        return;
    }

    const zoomLevel = initialViewBox[2] / readViewBox()[2];
    const tableScale = Math.min(1 / zoomLevel, MAX_TABLE_LABEL_SCALE);
    for (const label of tableLabelGroups) {
        label.element.setAttribute('transform', `translate(0 ${label.y}) scale(${tableScale})`);
    }

    const showConstraintLabels = zoomLevel >= MIN_CONSTRAINT_LABEL_ZOOM;
    for (const label of constraintLabelGroups) {
        label.element.setAttribute(
            'transform',
            `translate(${label.x} ${label.y}) scale(${tableScale})`
        );
        label.element.setAttribute('display', showConstraintLabels ? 'inline' : 'none');
    }
}

/**
 * Convert screen coordinates to the current SVG viewBox coordinates.
 * @param {!number} clientX screen x coordinate
 * @param {!number} clientY screen y coordinate
 * @returns {{x: !number, y: !number}} SVG coordinates
 */
function clientPointToSvg(clientX, clientY) {
    const point = GRAPH_SVG.createSVGPoint();
    point.x = clientX;
    point.y = clientY;
    const matrix = GRAPH_SVG.getScreenCTM();
    if (matrix === null) {
        throw new Error('The graph viewport is not available.');
    }
    const transformedPoint = point.matrixTransform(matrix.inverse());
    return { x: transformedPoint.x, y: transformedPoint.y };
}

/**
 * Read the current SVG viewBox.
 * @returns {!Array<!number>} x, y, width, and height
 */
function readViewBox() {
    return GRAPH_SVG.getAttribute('viewBox').trim().split(/\s+/).map(Number);
}

/**
 * Update the SVG viewBox.
 * @param {!Array<!number>} viewBox x, y, width, and height
 * @returns {void}
 */
function writeViewBox(viewBox) {
    GRAPH_SVG.setAttribute('viewBox', viewBox.join(' '));
}

/**
 * Create an SVG element with the supplied attributes.
 * @param {!string} name SVG element name
 * @param {!Object<string, (string | number)>} [attributes] SVG attributes
 * @returns {!SVGElement} created SVG element
 */
function createSvgElement(name, attributes = {}) {
    const element = document.createElementNS(SVG_NAMESPACE, name);
    for (const [attribute, value] of Object.entries(attributes)) {
        element.setAttribute(attribute, String(value));
    }
    return element;
}

return Object.freeze({ renderGraphFrontend });
})();
