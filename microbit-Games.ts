// micro:bit V14.1 — Mini-game Engine + Echo Maze
// Single-file edition. All modules share one MakeCode TypeScript scope.
// Do not add import/export statements.

// ============================================================================
// INCLUDED MODULE: engine_contract.ts
// ============================================================================

interface GameModule {
    id: number
    name: string
    init(now: number): void
    update(now: number): void
    handleInput(button: number): void
    render(): void
    dispose(): void
}

interface EngineGame {
    id: number
    name: string
    init(context: GameContext, now: number): void
    update(context: GameContext, now: number): void
    handleInput(context: GameContext, button: number): void
    handleEvent(context: GameContext, eventType: number, value1: number, value2: number): void
    render(context: GameContext): void
    dispose(context: GameContext): void
}

interface EntityService {
    capacity(): number
    create(type: number, x: number, y: number, data: number, nextMoveAt: number, nextActionAt: number): number
    remove(slot: number): void
    isActive(slot: number): boolean
    getType(slot: number): number
    getX(slot: number): number
    getY(slot: number): number
    setX(slot: number, x: number): void
    setY(slot: number, y: number): void
    setPosition(slot: number, x: number, y: number): void
    getData(slot: number): number
    setData(slot: number, data: number): void
    getNextMoveAt(slot: number): number
    setNextMoveAt(slot: number, time: number): void
    getNextActionAt(slot: number): number
    setNextActionAt(slot: number, time: number): void
    countByType(type: number): number
    findByTypeAndColumn(type: number, x: number): number
    hasByTypeAndColumn(type: number, x: number): boolean
    activeCount(): number
    freeCount(): number
}

interface RendererService {
    drawPixel(x: number, y: number): void
    setPixel(x: number, y: number, isOn: boolean): void
    setPixelBrightness(x: number, y: number, brightness: number): void
    drawPlayer(): void
    drawEntities(): void
    drawSharedWorld(): void
}

interface EngineConfig {
    tickMs: number
    maxFrameDeltaMs: number
    resultDelayMs: number
    playerStartX: number
    playerRow: number
    maxEventsPerTick: number
}

interface EngineDiagnostics {
    tickCount: number
    renderCount: number
    transitionCount: number
    eventDropCount: number
    activeEntityCount: number
    entityHighWaterMark: number
    registeredGameCount: number
}

interface GameContext {
    now(): number
    timeReached(deadline: number): boolean
    score(): number
    playerX(): number
    isRunning(): boolean
    movePlayer(direction: number): void
    movePlayerWrapped(direction: number): void
    addScore(points: number): void
    finish(won: boolean): void
    requestRender(): void
    emit(eventType: number, value1: number, value2: number): boolean
    random(minimum: number, maximum: number): number
    config: EngineConfig
    entities: EntityService
    renderer: RendererService
}

let GAME_BUTTON_A = 0
let GAME_BUTTON_B = 1
let GAME_BUTTON_AB = 2
let INPUT_CHORD_GRACE_MS = 60
let INPUT_CHORD_SUPPRESSION_MS = 60
let INPUT_PLATFORM_CHORD_EVENT_DEDUPE_MS = 350
let _inputChordActive = false
let _inputChordLockUntil = 0
let _inputChordLockSet = false
let _inputPendingA = false
let _inputPendingB = false
let _inputPendingAAt = 0
let _inputPendingBAt = 0
let _inputPreviousA = false
let _inputPreviousB = false
let _inputObservedA = false
let _inputObservedB = false
let _inputObservedAAt = 0
let _inputObservedBAt = 0
let _inputCommittedA = false
let _inputCommittedB = false
let _inputSingleCommittedDuringHold = false
let _inputSingleCommitHoldUntil = 0
let _inputPolledChordEventPending = false
let _inputPolledChordEventUntil = 0

// OS lifecycle: the game engine is updated only while Games is foregrounded.
let _gamesAppActive = false
let _gamesInputRequireRelease = true
let _gamesExitHandler: () => void = function () { }
let _gamesExitHandlerRegistered = false
let _gamesExitPending = false
let _inputChordStartedAt = 0
let _inputChordLongHandled = false
let INPUT_APP_EXIT_LONG_MS = 900

let GAME_EVENT_COLLISION = 1
let GAME_EVENT_ENTITY_SPAWNED = 2
let GAME_EVENT_ENTITY_REMOVED = 3
let GAME_EVENT_SCORE_CHANGED = 4
let GAME_EVENT_FINISH_REQUESTED = 5
let GAME_EVENT_CUSTOM_BASE = 100
let GAME_EVENT_SHOOTER_WAVE_STARTED = 20
let GAME_EVENT_SHOOTER_WAVE_CLEARED = 21
let GAME_EVENT_LIGHTS_OUT_TOGGLE = 22

let ENGINE_SCREEN_WIDTH = 5
let ENGINE_SCREEN_HEIGHT = 5
let ENGINE_PLAYER_START_X = 2
let ENGINE_PLAYER_ROW = 4
let ENGINE_TICK_MS = 20
let ENGINE_MAX_FRAME_DELTA_MS = 250
let ENGINE_RESULT_DELAY_MS = 1000
let ENGINE_MAX_GAMES = 8
let ENGINE_EVENT_CAPACITY = 32

let ENGINE_CONFIG: EngineConfig = {
    tickMs: 20,
    maxFrameDeltaMs: 250,
    resultDelayMs: 1000,
    playerStartX: 2,
    playerRow: 4,
    maxEventsPerTick: 32
}

// ============================================================================
// INCLUDED MODULE: entity_manager.ts
// ============================================================================

let ENTITY_TYPE_NONE = 0
let ENTITY_TYPE_DODGE_OBSTACLE = 1
let ENTITY_TYPE_ENEMY = 2
let ENTITY_TYPE_PLAYER_SHOT = 3
let ENTITY_TYPE_ENEMY_SHOT = 4
let ENTITY_POOL_CAPACITY = 20

let _entityType: number[] = []
let _entityX: number[] = []
let _entityY: number[] = []
let _entityData: number[] = []
let _entityActive: boolean[] = []
let _entityNextMoveAt: number[] = []
let _entityNextActionAt: number[] = []
let _entityPoolReady = false
let _entityActiveCount = 0
let _entityHighWaterMark = 0

function entityPoolInitialize() {
    if (_entityPoolReady) return
    for (let slot = 0; slot < ENTITY_POOL_CAPACITY; slot++) {
        _entityType.push(ENTITY_TYPE_NONE)
        _entityX.push(0)
        _entityY.push(0)
        _entityData.push(0)
        _entityActive.push(false)
        _entityNextMoveAt.push(0)
        _entityNextActionAt.push(0)
    }
    _entityPoolReady = true
}

function entitySlotIsValid(slot: number): boolean {
    return slot >= 0 && slot < ENTITY_POOL_CAPACITY && Math.floor(slot) == slot
}

function entityPoolClear() {
    entityPoolInitialize()
    for (let slot = 0; slot < ENTITY_POOL_CAPACITY; slot++) {
        _entityActive[slot] = false
        _entityType[slot] = ENTITY_TYPE_NONE
        _entityX[slot] = 0
        _entityY[slot] = 0
        _entityData[slot] = 0
        _entityNextMoveAt[slot] = 0
        _entityNextActionAt[slot] = 0
    }
    _entityActiveCount = 0
}

function entityCreate(type: number, x: number, y: number, data: number, nextMoveAt: number, nextActionAt: number): number {
    entityPoolInitialize()
    if (type == ENTITY_TYPE_NONE || x < 0 || x >= ENGINE_SCREEN_WIDTH ||
        y < 0 || y >= ENGINE_SCREEN_HEIGHT || Math.floor(x) != x || Math.floor(y) != y) return -1

    for (let slot = 0; slot < ENTITY_POOL_CAPACITY; slot++) {
        if (!_entityActive[slot]) {
            _entityType[slot] = type
            _entityX[slot] = x
            _entityY[slot] = y
            _entityData[slot] = data
            _entityNextMoveAt[slot] = nextMoveAt
            _entityNextActionAt[slot] = nextActionAt
            _entityActive[slot] = true
            _entityActiveCount += 1
            if (_entityActiveCount > _entityHighWaterMark) _entityHighWaterMark = _entityActiveCount
            return slot
        }
    }
    return -1
}

function entityRemove(slot: number) {
    entityPoolInitialize()
    if (!entitySlotIsValid(slot) || !_entityActive[slot]) return
    _entityActive[slot] = false
    _entityActiveCount = Math.max(0, _entityActiveCount - 1)
    _entityType[slot] = ENTITY_TYPE_NONE
    _entityX[slot] = 0
    _entityY[slot] = 0
    _entityData[slot] = 0
    _entityNextMoveAt[slot] = 0
    _entityNextActionAt[slot] = 0
}

function entityIsActive(slot: number): boolean {
    entityPoolInitialize()
    return entitySlotIsValid(slot) && _entityActive[slot]
}
function entityGetType(slot: number): number { return entityIsActive(slot) ? _entityType[slot] : ENTITY_TYPE_NONE }
function entityGetX(slot: number): number { return entityIsActive(slot) ? _entityX[slot] : -1 }
function entityGetY(slot: number): number { return entityIsActive(slot) ? _entityY[slot] : -1 }
function entitySetX(slot: number, x: number) { if (entityIsActive(slot) && x >= 0 && x < ENGINE_SCREEN_WIDTH && Math.floor(x) == x) _entityX[slot] = x }
function entitySetY(slot: number, y: number) { if (entityIsActive(slot) && y >= 0 && y < ENGINE_SCREEN_HEIGHT && Math.floor(y) == y) _entityY[slot] = y }
function entitySetPosition(slot: number, x: number, y: number) {
    if (entityIsActive(slot) && x >= 0 && x < ENGINE_SCREEN_WIDTH && y >= 0 && y < ENGINE_SCREEN_HEIGHT && Math.floor(x) == x && Math.floor(y) == y) {
        _entityX[slot] = x
        _entityY[slot] = y
    }
}
function entityGetData(slot: number): number { return entityIsActive(slot) ? _entityData[slot] : 0 }
function entitySetData(slot: number, data: number) { if (entityIsActive(slot)) _entityData[slot] = data }
function entityGetNextMoveAt(slot: number): number { return entityIsActive(slot) ? _entityNextMoveAt[slot] : 0 }
function entitySetNextMoveAt(slot: number, time: number) { if (entityIsActive(slot)) _entityNextMoveAt[slot] = time }
function entityGetNextActionAt(slot: number): number { return entityIsActive(slot) ? _entityNextActionAt[slot] : 0 }
function entitySetNextActionAt(slot: number, time: number) { if (entityIsActive(slot)) _entityNextActionAt[slot] = time }

function entityCountByType(type: number): number {
    entityPoolInitialize()
    let count = 0
    for (let slot = 0; slot < ENTITY_POOL_CAPACITY; slot++) if (_entityActive[slot] && _entityType[slot] == type) count++
    return count
}
function entityFindByTypeAndColumn(type: number, x: number): number {
    entityPoolInitialize()
    for (let slot = 0; slot < ENTITY_POOL_CAPACITY; slot++) if (_entityActive[slot] && _entityType[slot] == type && _entityX[slot] == x) return slot
    return -1
}
function entityHasByTypeAndColumn(type: number, x: number): boolean { return entityFindByTypeAndColumn(type, x) >= 0 }
function entityGetActiveCount(): number { entityPoolInitialize(); return _entityActiveCount }
function entityGetFreeCount(): number { entityPoolInitialize(); return ENTITY_POOL_CAPACITY - _entityActiveCount }

let _engineEntityService: EntityService = {
    capacity: function (): number { return ENTITY_POOL_CAPACITY },
    create: function (type: number, x: number, y: number, data: number, nextMoveAt: number, nextActionAt: number): number {
        let slot = entityCreate(type, x, y, data, nextMoveAt, nextActionAt)
        if (slot >= 0) engineEventEmit(GAME_EVENT_ENTITY_SPAWNED, type, slot)
        return slot
    },
    remove: function (slot: number) {
        if (entityIsActive(slot)) {
            let type = entityGetType(slot)
            entityRemove(slot)
            engineEventEmit(GAME_EVENT_ENTITY_REMOVED, type, slot)
        }
    },
    isActive: function (slot: number): boolean { return entityIsActive(slot) },
    getType: function (slot: number): number { return entityGetType(slot) },
    getX: function (slot: number): number { return entityGetX(slot) },
    getY: function (slot: number): number { return entityGetY(slot) },
    setX: function (slot: number, x: number) { entitySetX(slot, x) },
    setY: function (slot: number, y: number) { entitySetY(slot, y) },
    setPosition: function (slot: number, x: number, y: number) { entitySetPosition(slot, x, y) },
    getData: function (slot: number): number { return entityGetData(slot) },
    setData: function (slot: number, data: number) { entitySetData(slot, data) },
    getNextMoveAt: function (slot: number): number { return entityGetNextMoveAt(slot) },
    setNextMoveAt: function (slot: number, time: number) { entitySetNextMoveAt(slot, time) },
    getNextActionAt: function (slot: number): number { return entityGetNextActionAt(slot) },
    setNextActionAt: function (slot: number, time: number) { entitySetNextActionAt(slot, time) },
    countByType: function (type: number): number { return entityCountByType(type) },
    findByTypeAndColumn: function (type: number, x: number): number { return entityFindByTypeAndColumn(type, x) },
    hasByTypeAndColumn: function (type: number, x: number): boolean { return entityHasByTypeAndColumn(type, x) },
    activeCount: function (): number { return entityGetActiveCount() },
    freeCount: function (): number { return entityGetFreeCount() }
}
function entityGetHighWaterMark(): number { return _entityHighWaterMark }
function entityResetHighWaterMark() { _entityHighWaterMark = 0 }

// ============================================================================
// INCLUDED MODULE: event_bus.ts
// ============================================================================

let EVENT_QUEUE_CAPACITY = ENGINE_EVENT_CAPACITY
let _eventType: number[] = []
let _eventValue1: number[] = []
let _eventValue2: number[] = []
let _eventHead = 0
let _eventTail = 0
let _eventCount = 0
let _eventReady = false
let _eventCurrentType = 0
let _eventCurrentValue1 = 0
let _eventCurrentValue2 = 0
let _eventDroppedCount = 0

function eventBusInitialize() {
    if (_eventReady) return
    for (let i = 0; i < EVENT_QUEUE_CAPACITY; i++) {
        _eventType.push(0)
        _eventValue1.push(0)
        _eventValue2.push(0)
    }
    _eventReady = true
}
function eventBusClear() { eventBusInitialize(); _eventHead = 0; _eventTail = 0; _eventCount = 0 }
function eventBusDiscardPending() { _eventDroppedCount += _eventCount; eventBusClear() }
function engineEventEmit(eventType: number, value1: number, value2: number): boolean {
    eventBusInitialize()
    if (eventType <= 0 || _eventCount >= EVENT_QUEUE_CAPACITY) { _eventDroppedCount++; return false }
    _eventType[_eventTail] = eventType
    _eventValue1[_eventTail] = value1
    _eventValue2[_eventTail] = value2
    _eventTail = (_eventTail + 1) % EVENT_QUEUE_CAPACITY
    _eventCount++
    return true
}
function eventBusPop(): boolean {
    eventBusInitialize()
    if (_eventCount <= 0) return false
    _eventCurrentType = _eventType[_eventHead]
    _eventCurrentValue1 = _eventValue1[_eventHead]
    _eventCurrentValue2 = _eventValue2[_eventHead]
    _eventHead = (_eventHead + 1) % EVENT_QUEUE_CAPACITY
    _eventCount--
    return true
}
function eventBusCurrentType(): number { return _eventCurrentType }
function eventBusCurrentValue1(): number { return _eventCurrentValue1 }
function eventBusCurrentValue2(): number { return _eventCurrentValue2 }
function eventBusPendingCount(): number { return _eventCount }
function eventBusDroppedCount(): number { return _eventDroppedCount }

// ============================================================================
// INCLUDED MODULE: renderer.ts
// ============================================================================

let RENDER_WIDTH = ENGINE_SCREEN_WIDTH
let RENDER_HEIGHT = ENGINE_SCREEN_HEIGHT
let RENDER_PIXEL_COUNT = RENDER_WIDTH * RENDER_HEIGHT
let _renderFrame: number[] = []
let _renderPreviousFrame: number[] = []
let _rendererReady = false

function rendererInitialize() {
    if (_rendererReady) return
    for (let pixel = 0; pixel < RENDER_PIXEL_COUNT; pixel++) { _renderFrame.push(0); _renderPreviousFrame.push(-1) }
    _rendererReady = true
}
function rendererInvalidateCache() { rendererInitialize(); for (let pixel = 0; pixel < RENDER_PIXEL_COUNT; pixel++) _renderPreviousFrame[pixel] = -1 }
function rendererBeginFrame() { rendererInitialize(); for (let pixel = 0; pixel < RENDER_PIXEL_COUNT; pixel++) _renderFrame[pixel] = 0 }
function rendererSetPixelBrightness(x: number, y: number, brightness: number) {
    if (x < 0 || x >= RENDER_WIDTH || y < 0 || y >= RENDER_HEIGHT) return
    _renderFrame[y * RENDER_WIDTH + x] = Math.max(0, Math.min(255, Math.floor(brightness)))
}
function rendererSetPixel(x: number, y: number, isOn: boolean) { rendererSetPixelBrightness(x, y, isOn ? 255 : 0) }
function rendererDrawPixel(x: number, y: number) { rendererSetPixel(x, y, true) }
function rendererDrawPlayer() { rendererDrawPixel(engineGetPlayerX(), ENGINE_CONFIG.playerRow) }
function rendererDrawEntities() {
    for (let slot = 0; slot < ENTITY_POOL_CAPACITY; slot++) {
        if (!entityIsActive(slot)) continue
        let type = entityGetType(slot)
        let x = entityGetX(slot)
        let y = entityGetY(slot)
        if (type == ENTITY_TYPE_DODGE_OBSTACLE) {
            let safeGap = entityGetData(slot)
            for (let column = 0; column < RENDER_WIDTH; column++) if (column != safeGap) rendererDrawPixel(column, y)
        } else rendererDrawPixel(x, y)
    }
}
function rendererDrawSharedWorld() { rendererDrawPlayer(); rendererDrawEntities() }
function rendererFlushFrame() {
    rendererInitialize()
    let pixel = 0
    for (let y = 0; y < RENDER_HEIGHT; y++) {
        for (let x = 0; x < RENDER_WIDTH; x++) {
            if (_renderFrame[pixel] != _renderPreviousFrame[pixel]) {
                if (_renderFrame[pixel] > 0) led.plotBrightness(x, y, _renderFrame[pixel])
                else led.unplot(x, y)
                _renderPreviousFrame[pixel] = _renderFrame[pixel]
            }
            pixel++
        }
    }
}
let _engineRendererService: RendererService = {
    drawPixel: function (x: number, y: number) { rendererDrawPixel(x, y) },
    setPixel: function (x: number, y: number, isOn: boolean) { rendererSetPixel(x, y, isOn) },
    setPixelBrightness: function (x: number, y: number, brightness: number) { rendererSetPixelBrightness(x, y, brightness) },
    drawPlayer: function () { rendererDrawPlayer() },
    drawEntities: function () { rendererDrawEntities() },
    drawSharedWorld: function () { rendererDrawSharedWorld() }
}

// ============================================================================
// INCLUDED MODULE: engine.ts
// ============================================================================

let ENGINE_SCREEN_MENU = 0
let ENGINE_SCREEN_RUNNING = 1
let ENGINE_SCREEN_RESULT = 2
let _engineScreen = ENGINE_SCREEN_MENU
let _engineInitialized = false
let _engineUiDirty = true
let _engineClock = 0
let _engineLastRawTime = 0
let _engineSelectedGameIndex = 0
let _engineActiveGameIndex = -1
let _engineActiveGameDisposed = true
let _engineRunScore = 0
let _engineGameWon = false
let _engineResultScoreShown = false
let _engineResultScoreAt = 0
let _enginePlayerX = ENGINE_PLAYER_START_X
let _enginePendingFinish = false
let _enginePendingFinishWon = false
let _engineDispatchingEvents = false
let _engineTickCount = 0
let _engineRenderCount = 0
let _engineTransitionCount = 0
let _engineGame0: EngineGame
let _engineGame1: EngineGame
let _engineGame2: EngineGame
let _engineGame3: EngineGame
let _engineGame4: EngineGame
let _engineGame5: EngineGame
let _engineGame6: EngineGame
let _engineGame7: EngineGame
let _engineGameCount = 0

function engineNoOpEvent(context: GameContext, eventType: number, value1: number, value2: number) { }
function engineNoOpInit(context: GameContext, now: number) { }
function engineNoOpUpdate(context: GameContext, now: number) { }
function engineNoOpInput(context: GameContext, button: number) { }
function engineNoOpRender(context: GameContext) { }
function engineNoOpDispose(context: GameContext) { }
let _engineEmptyGame: EngineGame = {
    id: 0, name: "", init: engineNoOpInit, update: engineNoOpUpdate,
    handleInput: engineNoOpInput, handleEvent: engineNoOpEvent,
    render: engineNoOpRender, dispose: engineNoOpDispose
}
_engineGame0 = _engineEmptyGame
_engineGame1 = _engineEmptyGame
_engineGame2 = _engineEmptyGame
_engineGame3 = _engineEmptyGame
_engineGame4 = _engineEmptyGame
_engineGame5 = _engineEmptyGame
_engineGame6 = _engineEmptyGame
_engineGame7 = _engineEmptyGame

function engineGetRegisteredGame(index: number): EngineGame {
    if (index == 0) return _engineGame0
    if (index == 1) return _engineGame1
    if (index == 2) return _engineGame2
    if (index == 3) return _engineGame3
    if (index == 4) return _engineGame4
    if (index == 5) return _engineGame5
    if (index == 6) return _engineGame6
    if (index == 7) return _engineGame7
    return _engineEmptyGame
}
function engineStoreRegisteredGame(index: number, module: EngineGame): boolean {
    if (index == 0) _engineGame0 = module
    else if (index == 1) _engineGame1 = module
    else if (index == 2) _engineGame2 = module
    else if (index == 3) _engineGame3 = module
    else if (index == 4) _engineGame4 = module
    else if (index == 5) _engineGame5 = module
    else if (index == 6) _engineGame6 = module
    else if (index == 7) _engineGame7 = module
    else return false
    return true
}
function engineRegisterContextGame(module: EngineGame): boolean {
    if (_engineInitialized || _engineGameCount >= ENGINE_MAX_GAMES || module.id <= 0 || module.name.length == 0) return false
    for (let i = 0; i < _engineGameCount; i++) if (engineGetRegisteredGame(i).id == module.id) return false
    if (!engineStoreRegisteredGame(_engineGameCount, module)) return false
    _engineGameCount++
    return true
}
function engineAdaptLegacyGame(legacy: GameModule): EngineGame {
    return {
        id: legacy.id, name: legacy.name,
        init: function (context: GameContext, now: number) { legacy.init(now) },
        update: function (context: GameContext, now: number) { legacy.update(now) },
        handleInput: function (context: GameContext, button: number) { legacy.handleInput(button) },
        handleEvent: engineNoOpEvent,
        render: function (context: GameContext) { legacy.render() },
        dispose: function (context: GameContext) { legacy.dispose() }
    }
}
function engineRegisterGame(module: GameModule): boolean { return engineRegisterContextGame(engineAdaptLegacyGame(module)) }
function engineRegisterLegacyGame(module: GameModule): boolean { return engineRegisterGame(module) }

function engineNormalizeConfig() {
    ENGINE_CONFIG.tickMs = Math.max(10, Math.min(100, Math.floor(ENGINE_CONFIG.tickMs)))
    ENGINE_CONFIG.maxFrameDeltaMs = Math.max(ENGINE_CONFIG.tickMs, Math.min(1000, Math.floor(ENGINE_CONFIG.maxFrameDeltaMs)))
    ENGINE_CONFIG.resultDelayMs = Math.max(0, Math.min(10000, Math.floor(ENGINE_CONFIG.resultDelayMs)))
    ENGINE_CONFIG.playerStartX = Math.max(0, Math.min(ENGINE_SCREEN_WIDTH - 1, Math.floor(ENGINE_CONFIG.playerStartX)))
    ENGINE_CONFIG.playerRow = Math.max(2, Math.min(ENGINE_SCREEN_HEIGHT - 1, Math.floor(ENGINE_CONFIG.playerRow)))
    ENGINE_CONFIG.maxEventsPerTick = Math.max(1, Math.min(ENGINE_EVENT_CAPACITY, Math.floor(ENGINE_CONFIG.maxEventsPerTick)))
    ENGINE_TICK_MS = ENGINE_CONFIG.tickMs
    ENGINE_MAX_FRAME_DELTA_MS = ENGINE_CONFIG.maxFrameDeltaMs
    ENGINE_RESULT_DELAY_MS = ENGINE_CONFIG.resultDelayMs
    ENGINE_PLAYER_START_X = ENGINE_CONFIG.playerStartX
    ENGINE_PLAYER_ROW = ENGINE_CONFIG.playerRow
}

function engineBuildContext(): GameContext {
    return {
        now: function (): number { return engineGetTime() },
        timeReached: function (deadline: number): boolean { return engineTimeReached(engineGetTime(), deadline) },
        score: function (): number { return _engineRunScore },
        playerX: function (): number { return engineGetPlayerX() },
        isRunning: function (): boolean { return engineIsGameRunning() },
        movePlayer: function (direction: number) { engineMovePlayer(direction) },
        movePlayerWrapped: function (direction: number) { engineMovePlayerWrapped(direction) },
        addScore: function (points: number) { engineAddScore(points) },
        finish: function (won: boolean) { engineRequestFinish(won) },
        requestRender: function () { engineRequestRedraw() },
        emit: function (eventType: number, value1: number, value2: number): boolean { return engineEventEmit(eventType, value1, value2) },
        random: function (minimum: number, maximum: number): number { return randint(minimum, maximum) },
        config: ENGINE_CONFIG,
        entities: _engineEntityService,
        renderer: _engineRendererService
    }
}
let _engineContext: GameContext
function engineRequestRedraw() { _engineUiDirty = true }

function engineEnsureInitialized(rawNow: number) {
    if (_engineInitialized) return
    engineNormalizeConfig()
    _engineContext = engineBuildContext()
    _engineClock = 0
    _engineLastRawTime = rawNow
    _enginePlayerX = ENGINE_CONFIG.playerStartX
    entityPoolInitialize()
    entityPoolClear()
    entityResetHighWaterMark()
    eventBusInitialize()
    eventBusClear()
    rendererInitialize()
    rendererInvalidateCache()
    registerBuiltInGames()
    _engineInitialized = true
    _engineUiDirty = true
}
function engineAdvanceClock(rawNow: number) {
    let delta = (rawNow - _engineLastRawTime) | 0
    if (delta < 0) delta = 0
    if (delta > ENGINE_CONFIG.maxFrameDeltaMs) delta = ENGINE_CONFIG.maxFrameDeltaMs
    _engineLastRawTime = rawNow
    _engineClock = (_engineClock + delta) | 0
}
function engineTimeReached(now: number, deadline: number): boolean { return ((now - deadline) | 0) >= 0 }
function engineGetTime(): number { return _engineClock }
function engineGetPlayerX(): number { return _enginePlayerX }
function engineGetScore(): number { return _engineRunScore }
function engineGetGameCount(): number { return _engineGameCount }
function engineGetEventDropCount(): number { return eventBusDroppedCount() }
function engineGetTickCount(): number { return _engineTickCount }
function engineGetRenderCount(): number { return _engineRenderCount }
function engineGetTransitionCount(): number { return _engineTransitionCount }
function engineGetActiveEntityCount(): number { return entityGetActiveCount() }
function engineGetEntityHighWaterMark(): number { return entityGetHighWaterMark() }
function engineGetDiagnostics(): EngineDiagnostics {
    return {
        tickCount: _engineTickCount, renderCount: _engineRenderCount,
        transitionCount: _engineTransitionCount, eventDropCount: eventBusDroppedCount(),
        activeEntityCount: entityGetActiveCount(), entityHighWaterMark: entityGetHighWaterMark(),
        registeredGameCount: _engineGameCount
    }
}
function engineGetActiveGame(): EngineGame { return engineGetRegisteredGame(_engineActiveGameIndex) }
function engineIsGameRunning(): boolean { return _engineScreen == ENGINE_SCREEN_RUNNING && !_enginePendingFinish }

function engineMovePlayer(direction: number) {
    if (!engineIsGameRunning()) return
    let nextX = Math.max(0, Math.min(ENGINE_SCREEN_WIDTH - 1, _enginePlayerX + direction))
    if (nextX != _enginePlayerX) { _enginePlayerX = nextX; engineRequestRedraw() }
}
function engineMovePlayerWrapped(direction: number) {
    if (!engineIsGameRunning() || direction == 0) return
    let step = direction < 0 ? -1 : 1
    let nextX = (_enginePlayerX + step + ENGINE_SCREEN_WIDTH) % ENGINE_SCREEN_WIDTH
    if (nextX != _enginePlayerX) { _enginePlayerX = nextX; engineRequestRedraw() }
}
function engineAddScore(points: number) {
    if (!engineIsGameRunning()) return
    let wholePoints = Math.floor(points)
    if (wholePoints <= 0) return
    _engineRunScore += wholePoints
    game.setScore(_engineRunScore)
    engineEventEmit(GAME_EVENT_SCORE_CHANGED, wholePoints, _engineRunScore)
}
function engineResetScore() { _engineRunScore = 0; game.setScore(0) }

function engineDisposeActiveGame() {
    if (_engineActiveGameIndex >= 0 && _engineActiveGameIndex < _engineGameCount && !_engineActiveGameDisposed) {
        _engineActiveGameDisposed = true
        engineGetActiveGame().dispose(_engineContext)
    }
    _engineActiveGameIndex = -1
    entityPoolClear()
}
function engineRequestFinish(won: boolean) {
    if (_engineScreen != ENGINE_SCREEN_RUNNING || _enginePendingFinish) return
    _enginePendingFinish = true
    _enginePendingFinishWon = won
    engineEventEmit(GAME_EVENT_FINISH_REQUESTED, won ? 1 : 0, _engineRunScore)
}
function engineFinishGame(won: boolean) {
    if (_engineScreen != ENGINE_SCREEN_RUNNING) return
    _engineTransitionCount++
    _enginePendingFinish = false
    _enginePendingFinishWon = false
    _engineGameWon = won
    // Move out of RUNNING before disposal so callbacks cannot mutate the result.
    _engineScreen = ENGINE_SCREEN_RESULT
    inputClearPending()
    engineDisposeActiveGame()
    eventBusClear()
    _engineResultScoreShown = false
    _engineResultScoreAt = (_engineClock + ENGINE_CONFIG.resultDelayMs) | 0
    game.setScore(_engineRunScore)
    rendererInvalidateCache()
    engineRequestRedraw()
}
function engineDispatchEvents() {
    if (_engineDispatchingEvents) return
    _engineDispatchingEvents = true
    let processed = 0
    while (eventBusPop()) {
        let eventType = eventBusCurrentType()
        let value1 = eventBusCurrentValue1()
        let value2 = eventBusCurrentValue2()
        processed++
        if (_engineScreen == ENGINE_SCREEN_RUNNING && _engineActiveGameIndex >= 0 && !_engineActiveGameDisposed) {
            engineGetActiveGame().handleEvent(_engineContext, eventType, value1, value2)
        }
        if (processed >= ENGINE_CONFIG.maxEventsPerTick && eventBusPendingCount() > 0) { eventBusDiscardPending(); break }
    }
    _engineDispatchingEvents = false
    if (_enginePendingFinish && _engineScreen == ENGINE_SCREEN_RUNNING) {
        let won = _enginePendingFinishWon
        _enginePendingFinish = false
        engineFinishGame(won)
    }
}
function engineStartGame(index: number) {
    engineEnsureInitialized(control.millis())
    if (index < 0 || index >= _engineGameCount) return
    inputClearPending()
    if (_engineScreen == ENGINE_SCREEN_RUNNING) engineDisposeActiveGame()
    eventBusClear()
    entityPoolClear()
    entityResetHighWaterMark()
    engineResetScore()
    _enginePlayerX = ENGINE_CONFIG.playerStartX
    _engineActiveGameIndex = index
    _engineTransitionCount++
    _engineActiveGameDisposed = false
    _engineScreen = ENGINE_SCREEN_RUNNING
    _engineResultScoreShown = false
    _enginePendingFinish = false
    _enginePendingFinishWon = false
    rendererInvalidateCache()
    engineGetActiveGame().init(_engineContext, _engineClock)
    engineRequestRedraw()
    engineDispatchEvents()
}
function engineStartSelectedGame() { engineStartGame(_engineSelectedGameIndex) }
function engineReturnToMenu() {
    inputClearPending()
    if (_engineScreen == ENGINE_SCREEN_RUNNING) engineDisposeActiveGame()
    else entityPoolClear()
    _engineTransitionCount++
    eventBusClear()
    _enginePendingFinish = false
    _enginePendingFinishWon = false
    _engineScreen = ENGINE_SCREEN_MENU
    _enginePlayerX = ENGINE_CONFIG.playerStartX
    _engineResultScoreShown = false
    rendererInvalidateCache()
    engineRequestRedraw()
}
function engineSelectPreviousGame() {
    if (_engineGameCount <= 0) return
    _engineSelectedGameIndex = (_engineSelectedGameIndex + _engineGameCount - 1) % _engineGameCount
    engineRequestRedraw()
}
function engineSelectNextGame() {
    if (_engineGameCount <= 0) return
    _engineSelectedGameIndex = (_engineSelectedGameIndex + 1) % _engineGameCount
    engineRequestRedraw()
}
function engineHandleButton(button: number) {
    engineEnsureInitialized(control.millis())
    if (_engineScreen == ENGINE_SCREEN_MENU) {
        if (button == GAME_BUTTON_A) engineSelectPreviousGame()
        else if (button == GAME_BUTTON_B) engineSelectNextGame()
        else if (button == GAME_BUTTON_AB) engineStartSelectedGame()
    } else if (_engineScreen == ENGINE_SCREEN_RUNNING) {
        if (!engineIsGameRunning()) return
        engineGetActiveGame().handleInput(_engineContext, button)
        engineDispatchEvents()
    } else if (_engineScreen == ENGINE_SCREEN_RESULT && button == GAME_BUTTON_AB) engineReturnToMenu()
}
function engineRenderIfDirty() {
    if (!_engineUiDirty) return
    _engineUiDirty = false
    _engineRenderCount++
    if (_engineScreen == ENGINE_SCREEN_MENU) {
        basic.clearScreen()
        basic.showNumber(_engineSelectedGameIndex + 1)
    } else if (_engineScreen == ENGINE_SCREEN_RUNNING) {
        rendererBeginFrame()
        engineGetActiveGame().render(_engineContext)
        rendererFlushFrame()
    } else if (_engineScreen == ENGINE_SCREEN_RESULT) {
        basic.clearScreen()
        if (_engineGameWon) basic.showIcon(IconNames.Yes)
        else basic.showIcon(IconNames.No)
    }
}
function engineTick(rawNow: number) {
    engineEnsureInitialized(rawNow)
    _engineTickCount++
    engineAdvanceClock(rawNow)
    inputUpdateChordLock(rawNow)
    inputProcessPending(rawNow)
    if (_engineScreen == ENGINE_SCREEN_RUNNING && engineIsGameRunning()) {
        engineGetActiveGame().update(_engineContext, _engineClock)
        engineDispatchEvents()
    }
    if (_engineScreen == ENGINE_SCREEN_RESULT && !_engineResultScoreShown && engineTimeReached(_engineClock, _engineResultScoreAt)) {
        _engineResultScoreShown = true
        basic.showNumber(_engineRunScore)
    }
    engineRenderIfDirty()
}
function engineGetActiveGameTime(): number { return engineGetTime() }
function engineGetActivePlayerX(): number { return engineGetPlayerX() }
function engineRequestRenderLegacy() { engineRequestRedraw() }
function engineGetCurrentScore(): number { return engineGetScore() }
function engineGetSelectedGameIndex(): number { return _engineSelectedGameIndex }
function engineGetCurrentScreen(): number { return _engineScreen }

// ============================================================================
// INCLUDED MODULE: game_dodge.ts
// ============================================================================

interface DodgeGameConfig {
    initialIntervalMs: number
    minimumIntervalMs: number
    intervalReductionMs: number
    poolRetryMs: number
    pointsPerRow: number
}
let DODGE_CONFIG: DodgeGameConfig = {
    initialIntervalMs: 500,
    minimumIntervalMs: 120,
    intervalReductionMs: 5,
    poolRetryMs: 100,
    pointsPerRow: 1
}
let _dodgeFallInterval = DODGE_CONFIG.initialIntervalMs
let _dodgeNextSpawnAt = 0

function dodgeNormalizeConfig() {
    DODGE_CONFIG.initialIntervalMs = Math.max(150, Math.min(3000, Math.floor(DODGE_CONFIG.initialIntervalMs)))
    DODGE_CONFIG.minimumIntervalMs = Math.max(80, Math.min(DODGE_CONFIG.initialIntervalMs, Math.floor(DODGE_CONFIG.minimumIntervalMs)))
    DODGE_CONFIG.intervalReductionMs = Math.max(0, Math.min(100, Math.floor(DODGE_CONFIG.intervalReductionMs)))
    DODGE_CONFIG.poolRetryMs = Math.max(20, Math.min(1000, Math.floor(DODGE_CONFIG.poolRetryMs)))
    DODGE_CONFIG.pointsPerRow = Math.max(1, Math.min(100, Math.floor(DODGE_CONFIG.pointsPerRow)))
}
function dodgeInit(context: GameContext, now: number) {
    dodgeNormalizeConfig()
    _dodgeFallInterval = DODGE_CONFIG.initialIntervalMs
    _dodgeNextSpawnAt = now + _dodgeFallInterval
}
function dodgeDispose(context: GameContext) {
    _dodgeFallInterval = DODGE_CONFIG.initialIntervalMs
    _dodgeNextSpawnAt = 0
}
function dodgeSpawnObstacle(context: GameContext, now: number) {
    let safeGap = context.random(0, ENGINE_SCREEN_WIDTH - 1)
    let slot = context.entities.create(ENTITY_TYPE_DODGE_OBSTACLE, 0, 0, safeGap, now + _dodgeFallInterval, 0)
    if (slot < 0) _dodgeNextSpawnAt = now + DODGE_CONFIG.poolRetryMs
    else context.requestRender()
}
function dodgeUpdate(context: GameContext, now: number) {
    if (context.entities.countByType(ENTITY_TYPE_DODGE_OBSTACLE) == 0 && context.timeReached(_dodgeNextSpawnAt)) {
        dodgeSpawnObstacle(context, now)
    }
    for (let slot = 0; slot < context.entities.capacity(); slot++) {
        if (!context.entities.isActive(slot) || context.entities.getType(slot) != ENTITY_TYPE_DODGE_OBSTACLE) continue
        if (!context.timeReached(context.entities.getNextMoveAt(slot))) continue
        let nextY = context.entities.getY(slot) + 1
        context.entities.setY(slot, nextY)
        context.entities.setNextMoveAt(slot, now + _dodgeFallInterval)
        context.requestRender()
        if (nextY >= context.config.playerRow) {
            if (context.playerX() != context.entities.getData(slot)) {
                context.emit(GAME_EVENT_COLLISION, ENTITY_TYPE_DODGE_OBSTACLE, slot)
                context.finish(false)
                return
            }
            context.entities.remove(slot)
            context.addScore(DODGE_CONFIG.pointsPerRow)
            _dodgeFallInterval = Math.max(DODGE_CONFIG.minimumIntervalMs, _dodgeFallInterval - DODGE_CONFIG.intervalReductionMs)
            _dodgeNextSpawnAt = now + _dodgeFallInterval
            context.requestRender()
        }
    }
}
function dodgeHandleInput(context: GameContext, button: number) {
    if (button == GAME_BUTTON_A) context.movePlayer(-1)
    else if (button == GAME_BUTTON_B) context.movePlayer(1)
}
function dodgeHandleEvent(context: GameContext, eventType: number, value1: number, value2: number) { }
function dodgeRender(context: GameContext) { context.renderer.drawSharedWorld() }
function dodgeCreateModule(): EngineGame {
    return {
        id: 1, name: "DODGE", init: dodgeInit, update: dodgeUpdate,
        handleInput: dodgeHandleInput, handleEvent: dodgeHandleEvent,
        render: dodgeRender, dispose: dodgeDispose
    }
}

// ============================================================================
// INCLUDED MODULE: game_shooter.ts
// ============================================================================

interface ShooterGameConfig {
    playerShotMoveMs: number
    enemyShotMoveMs: number
    playerFireCooldownMs: number
    enemyMinimumReloadMs: number
    enemyMaximumReloadMs: number
    poolRetryMs: number
    pointsPerEnemy: number
    waveTransitionMs: number
    reloadReductionPerWaveMs: number
    minimumEnemyReloadMs: number
    enemyShotAccelerationPerWaveMs: number
    minimumEnemyShotMoveMs: number
    waveBonus: number
    maximumDifficultyWave: number
}
let SHOOTER_CONFIG: ShooterGameConfig = {
    playerShotMoveMs: 100,
    enemyShotMoveMs: 220,
    playerFireCooldownMs: 500,
    enemyMinimumReloadMs: 1100,
    enemyMaximumReloadMs: 4800,
    poolRetryMs: 250,
    pointsPerEnemy: 1,
    waveTransitionMs: 1000,
    reloadReductionPerWaveMs: 100,
    minimumEnemyReloadMs: 350,
    enemyShotAccelerationPerWaveMs: 12,
    minimumEnemyShotMoveMs: 80,
    waveBonus: 3,
    maximumDifficultyWave: 30
}
let _shooterNextPlayerShotAt = 0
let _shooterWave = 1
let _shooterIntermission = false
let _shooterNextWaveAt = 0

function shooterNormalizeConfig() {
    SHOOTER_CONFIG.playerShotMoveMs = Math.max(40, Math.min(1000, Math.floor(SHOOTER_CONFIG.playerShotMoveMs)))
    SHOOTER_CONFIG.enemyShotMoveMs = Math.max(40, Math.min(1500, Math.floor(SHOOTER_CONFIG.enemyShotMoveMs)))
    SHOOTER_CONFIG.playerFireCooldownMs = Math.max(100, Math.min(5000, Math.floor(SHOOTER_CONFIG.playerFireCooldownMs)))
    SHOOTER_CONFIG.enemyMinimumReloadMs = Math.max(200, Math.min(10000, Math.floor(SHOOTER_CONFIG.enemyMinimumReloadMs)))
    SHOOTER_CONFIG.enemyMaximumReloadMs = Math.max(SHOOTER_CONFIG.enemyMinimumReloadMs, Math.min(15000, Math.floor(SHOOTER_CONFIG.enemyMaximumReloadMs)))
    SHOOTER_CONFIG.poolRetryMs = Math.max(50, Math.min(2000, Math.floor(SHOOTER_CONFIG.poolRetryMs)))
    SHOOTER_CONFIG.pointsPerEnemy = Math.max(1, Math.min(100, Math.floor(SHOOTER_CONFIG.pointsPerEnemy)))
    SHOOTER_CONFIG.waveTransitionMs = Math.max(250, Math.min(5000, Math.floor(SHOOTER_CONFIG.waveTransitionMs)))
    SHOOTER_CONFIG.reloadReductionPerWaveMs = Math.max(0, Math.min(500, Math.floor(SHOOTER_CONFIG.reloadReductionPerWaveMs)))
    SHOOTER_CONFIG.minimumEnemyReloadMs = Math.max(150, Math.min(3000, Math.floor(SHOOTER_CONFIG.minimumEnemyReloadMs)))
    SHOOTER_CONFIG.enemyShotAccelerationPerWaveMs = Math.max(0, Math.min(100, Math.floor(SHOOTER_CONFIG.enemyShotAccelerationPerWaveMs)))
    SHOOTER_CONFIG.minimumEnemyShotMoveMs = Math.max(50, Math.min(SHOOTER_CONFIG.enemyShotMoveMs, Math.floor(SHOOTER_CONFIG.minimumEnemyShotMoveMs)))
    SHOOTER_CONFIG.waveBonus = Math.max(0, Math.min(100, Math.floor(SHOOTER_CONFIG.waveBonus)))
    SHOOTER_CONFIG.maximumDifficultyWave = Math.max(1, Math.min(30, Math.floor(SHOOTER_CONFIG.maximumDifficultyWave)))
    SHOOTER_CONFIG.minimumEnemyReloadMs = Math.min(SHOOTER_CONFIG.minimumEnemyReloadMs, SHOOTER_CONFIG.enemyMinimumReloadMs)
    // Ensure the random reload range remains non-zero for all valid settings.
    SHOOTER_CONFIG.enemyMaximumReloadMs = Math.max(SHOOTER_CONFIG.enemyMinimumReloadMs + 100, SHOOTER_CONFIG.enemyMaximumReloadMs)
}
function shooterDifficultyStep(): number { return Math.min(SHOOTER_CONFIG.maximumDifficultyWave - 1, Math.max(0, _shooterWave - 1)) }
function shooterCurrentMinimumReloadMs(): number {
    return Math.max(SHOOTER_CONFIG.minimumEnemyReloadMs, SHOOTER_CONFIG.enemyMinimumReloadMs - shooterDifficultyStep() * SHOOTER_CONFIG.reloadReductionPerWaveMs)
}
function shooterCurrentMaximumReloadMs(): number {
    let minimum = shooterCurrentMinimumReloadMs()
    let reduced = SHOOTER_CONFIG.enemyMaximumReloadMs - shooterDifficultyStep() * SHOOTER_CONFIG.reloadReductionPerWaveMs * 2
    return Math.max(minimum + 100, reduced)
}
function shooterCurrentEnemyShotMoveMs(): number {
    return Math.max(SHOOTER_CONFIG.minimumEnemyShotMoveMs, SHOOTER_CONFIG.enemyShotMoveMs - shooterDifficultyStep() * SHOOTER_CONFIG.enemyShotAccelerationPerWaveMs)
}
function shooterRandomReload(context: GameContext): number { return context.random(shooterCurrentMinimumReloadMs(), shooterCurrentMaximumReloadMs()) }
function shooterSpawnWave(context: GameContext, now: number) {
    _shooterWave = Math.min(999, _shooterWave + (_shooterIntermission ? 1 : 0))
    _shooterIntermission = false
    _shooterNextWaveAt = 0
    for (let x = 0; x < ENGINE_SCREEN_WIDTH; x++) {
        let enemySlot = context.entities.create(ENTITY_TYPE_ENEMY, x, 0, 0, 0, now + shooterRandomReload(context))
        if (enemySlot < 0) { context.finish(false); return }
    }
    context.emit(GAME_EVENT_SHOOTER_WAVE_STARTED, _shooterWave, shooterCurrentEnemyShotMoveMs())
    context.requestRender()
}
function shooterInit(context: GameContext, now: number) {
    shooterNormalizeConfig()
    _shooterNextPlayerShotAt = now
    _shooterWave = 0
    _shooterIntermission = true
    _shooterNextWaveAt = now
    shooterSpawnWave(context, now)
}
function shooterDispose(context: GameContext) {
    _shooterNextPlayerShotAt = 0
    _shooterWave = 1
    _shooterIntermission = false
    _shooterNextWaveAt = 0
}
function shooterFirePlayerShot(context: GameContext) {
    if (_shooterIntermission || !context.isRunning()) return
    let now = context.now()
    if (context.entities.countByType(ENTITY_TYPE_PLAYER_SHOT) > 0 || !context.timeReached(_shooterNextPlayerShotAt)) return
    let shotSlot = context.entities.create(ENTITY_TYPE_PLAYER_SHOT, context.playerX(), context.config.playerRow - 1, 0, now + SHOOTER_CONFIG.playerShotMoveMs, 0)
    if (shotSlot >= 0) {
        _shooterNextPlayerShotAt = now + SHOOTER_CONFIG.playerFireCooldownMs
        context.requestRender()
    }
}
function shooterUpdatePlayerShots(context: GameContext, now: number) {
    for (let slot = 0; slot < context.entities.capacity(); slot++) {
        if (!context.entities.isActive(slot) || context.entities.getType(slot) != ENTITY_TYPE_PLAYER_SHOT) continue
        if (!context.timeReached(context.entities.getNextMoveAt(slot))) continue
        let nextY = context.entities.getY(slot) - 1
        let column = context.entities.getX(slot)
        context.entities.setY(slot, nextY)
        context.entities.setNextMoveAt(slot, now + SHOOTER_CONFIG.playerShotMoveMs)
        context.requestRender()
        if (nextY <= 0) {
            let targetSlot = context.entities.findByTypeAndColumn(ENTITY_TYPE_ENEMY, column)
            if (targetSlot >= 0) { context.entities.remove(targetSlot); context.addScore(SHOOTER_CONFIG.pointsPerEnemy) }
            context.entities.remove(slot)
            context.requestRender()
        }
    }
}
function shooterUpdateEnemyActions(context: GameContext, now: number) {
    for (let slot = 0; slot < context.entities.capacity(); slot++) {
        if (!context.entities.isActive(slot) || context.entities.getType(slot) != ENTITY_TYPE_ENEMY) continue
        let column = context.entities.getX(slot)
        if (!context.timeReached(context.entities.getNextActionAt(slot))) continue
        if (context.entities.hasByTypeAndColumn(ENTITY_TYPE_ENEMY_SHOT, column)) continue
        let shotSlot = context.entities.create(ENTITY_TYPE_ENEMY_SHOT, column, 1, 0, now + shooterCurrentEnemyShotMoveMs(), 0)
        if (shotSlot < 0) context.entities.setNextActionAt(slot, now + SHOOTER_CONFIG.poolRetryMs)
        else context.requestRender()
    }
}
function shooterUpdateEnemyShots(context: GameContext, now: number) {
    for (let slot = 0; slot < context.entities.capacity(); slot++) {
        if (!context.entities.isActive(slot) || context.entities.getType(slot) != ENTITY_TYPE_ENEMY_SHOT) continue
        if (!context.timeReached(context.entities.getNextMoveAt(slot))) continue
        let column = context.entities.getX(slot)
        let nextY = context.entities.getY(slot) + 1
        context.entities.setY(slot, nextY)
        context.entities.setNextMoveAt(slot, now + shooterCurrentEnemyShotMoveMs())
        context.requestRender()
        if (nextY >= context.config.playerRow) {
            if (context.playerX() == column) {
                context.emit(GAME_EVENT_COLLISION, ENTITY_TYPE_ENEMY_SHOT, slot)
                context.finish(false)
                return
            }
            context.entities.remove(slot)
            let ownerSlot = context.entities.findByTypeAndColumn(ENTITY_TYPE_ENEMY, column)
            if (ownerSlot >= 0) context.entities.setNextActionAt(ownerSlot, now + shooterRandomReload(context))
            context.requestRender()
        }
    }
}
function shooterBeginIntermission(context: GameContext, now: number) {
    _shooterIntermission = true
    _shooterNextWaveAt = now + SHOOTER_CONFIG.waveTransitionMs
    for (let slot = 0; slot < context.entities.capacity(); slot++) {
        if (context.entities.isActive(slot)) {
            let type = context.entities.getType(slot)
            if (type == ENTITY_TYPE_ENEMY_SHOT || type == ENTITY_TYPE_PLAYER_SHOT) context.entities.remove(slot)
        }
    }
    context.addScore(SHOOTER_CONFIG.waveBonus * _shooterWave)
    context.emit(GAME_EVENT_SHOOTER_WAVE_CLEARED, _shooterWave, context.score())
    context.requestRender()
}
function shooterUpdate(context: GameContext, now: number) {
    if (_shooterIntermission) {
        if (context.timeReached(_shooterNextWaveAt)) shooterSpawnWave(context, now)
        return
    }
    shooterUpdatePlayerShots(context, now)
    if (!context.isRunning()) return
    if (context.entities.countByType(ENTITY_TYPE_ENEMY) == 0) { shooterBeginIntermission(context, now); return }
    shooterUpdateEnemyActions(context, now)
    shooterUpdateEnemyShots(context, now)
    if (context.isRunning() && context.entities.countByType(ENTITY_TYPE_ENEMY) == 0) shooterBeginIntermission(context, now)
}
function shooterHandleInput(context: GameContext, button: number) {
    if (button == GAME_BUTTON_A) context.movePlayerWrapped(-1)
    else if (button == GAME_BUTTON_B) context.movePlayerWrapped(1)
    else if (button == GAME_BUTTON_AB) shooterFirePlayerShot(context)
}
function shooterHandleEvent(context: GameContext, eventType: number, value1: number, value2: number) { }
function shooterRender(context: GameContext) {
    if (!_shooterIntermission) { context.renderer.drawSharedWorld(); return }
    context.renderer.drawPlayer()
    let pips = ((_shooterWave - 1) % ENGINE_SCREEN_WIDTH) + 1
    for (let x = 0; x < pips; x++) context.renderer.drawPixel(x, 0)
}
function shooterGetWave(): number { return _shooterWave }
function shooterIsIntermission(): boolean { return _shooterIntermission }
function shooterCreateModule(): EngineGame {
    return {
        id: 2, name: "SPACE INVADERS", init: shooterInit, update: shooterUpdate,
        handleInput: shooterHandleInput, handleEvent: shooterHandleEvent,
        render: shooterRender, dispose: shooterDispose
    }
}

// ============================================================================
// INCLUDED MODULE: game_lights_out.ts
// ============================================================================

interface LightsOutGameConfig {
    minimumScrambleMoves: number
    maximumScrambleMoves: number
    minimumInitialLitCells: number
    cursorBlinkMs: number
    maximumScore: number
    scorePenaltyPerMove: number
}
let LIGHTS_OUT_CONFIG: LightsOutGameConfig = {
    minimumScrambleMoves: 16,
    maximumScrambleMoves: 28,
    minimumInitialLitCells: 5,
    cursorBlinkMs: 300,
    maximumScore: 100,
    scorePenaltyPerMove: 2
}
let LIGHTS_OUT_CELL_COUNT = ENGINE_SCREEN_WIDTH * ENGINE_SCREEN_HEIGHT
let _lightsOutBoard: number[] = []
let _lightsOutScrambleMoves: number[] = []
let _lightsOutCursor = 12
let _lightsOutCursorVisible = true
let _lightsOutNextBlinkAt = 0
let _lightsOutMoveCount = 0
let _lightsOutInitialLitCount = 0

// A known 15-move solution of the all-lit 5x5 board. Applying these legal
// cross-toggles to an empty board produces 25 lit cells; replaying them solves it.
let LIGHTS_OUT_GUARANTEED_MOVES: number[] = [1, 2, 4, 6, 7, 8, 12, 13, 14, 15, 16, 18, 19, 20, 21]

function lightsOutEnsureBoard() {
    if (_lightsOutBoard.length > 0) return
    for (let index = 0; index < LIGHTS_OUT_CELL_COUNT; index++) _lightsOutBoard.push(0)
}
function lightsOutNormalizeConfig() {
    // A guaranteed fallback needs at least 15 moves. An odd target length lets
    // us pad the 15-move solution with cancelling pairs without changing its board.
    LIGHTS_OUT_CONFIG.minimumScrambleMoves = Math.max(15, Math.min(149, Math.floor(LIGHTS_OUT_CONFIG.minimumScrambleMoves)))
    LIGHTS_OUT_CONFIG.maximumScrambleMoves = Math.max(LIGHTS_OUT_CONFIG.minimumScrambleMoves, Math.min(151, Math.floor(LIGHTS_OUT_CONFIG.maximumScrambleMoves)))
    if (LIGHTS_OUT_CONFIG.minimumScrambleMoves % 2 == 0 &&
        LIGHTS_OUT_CONFIG.maximumScrambleMoves == LIGHTS_OUT_CONFIG.minimumScrambleMoves) {
        LIGHTS_OUT_CONFIG.maximumScrambleMoves++
    }
    LIGHTS_OUT_CONFIG.minimumInitialLitCells = Math.max(1, Math.min(LIGHTS_OUT_CELL_COUNT, Math.floor(LIGHTS_OUT_CONFIG.minimumInitialLitCells)))
    LIGHTS_OUT_CONFIG.cursorBlinkMs = Math.max(100, Math.min(1000, Math.floor(LIGHTS_OUT_CONFIG.cursorBlinkMs)))
    LIGHTS_OUT_CONFIG.maximumScore = Math.max(10, Math.min(1000, Math.floor(LIGHTS_OUT_CONFIG.maximumScore)))
    LIGHTS_OUT_CONFIG.scorePenaltyPerMove = Math.max(0, Math.min(20, Math.floor(LIGHTS_OUT_CONFIG.scorePenaltyPerMove)))
}
function lightsOutToggleCell(index: number) {
    if (index < 0 || index >= LIGHTS_OUT_CELL_COUNT) return
    _lightsOutBoard[index] = _lightsOutBoard[index] == 1 ? 0 : 1
}
function lightsOutApplyCross(index: number) {
    if (index < 0 || index >= LIGHTS_OUT_CELL_COUNT) return
    let x = index % ENGINE_SCREEN_WIDTH
    let y = Math.floor(index / ENGINE_SCREEN_WIDTH)
    lightsOutToggleCell(index)
    if (x > 0) lightsOutToggleCell(index - 1)
    if (x < ENGINE_SCREEN_WIDTH - 1) lightsOutToggleCell(index + 1)
    if (y > 0) lightsOutToggleCell(index - ENGINE_SCREEN_WIDTH)
    if (y < ENGINE_SCREEN_HEIGHT - 1) lightsOutToggleCell(index + ENGINE_SCREEN_WIDTH)
}
function lightsOutCountLit(): number {
    let count = 0
    for (let index = 0; index < LIGHTS_OUT_CELL_COUNT; index++) if (_lightsOutBoard[index] == 1) count++
    return count
}
function lightsOutClearBoard() {
    lightsOutEnsureBoard()
    for (let index = 0; index < LIGHTS_OUT_CELL_COUNT; index++) _lightsOutBoard[index] = 0
}
function lightsOutBuildGuaranteedFallback(context: GameContext) {
    lightsOutClearBoard()
    _lightsOutScrambleMoves = []
    for (let i = 0; i < LIGHTS_OUT_GUARANTEED_MOVES.length; i++) {
        let cell = LIGHTS_OUT_GUARANTEED_MOVES[i]
        _lightsOutScrambleMoves.push(cell)
        lightsOutApplyCross(cell)
    }
    let minimum = LIGHTS_OUT_CONFIG.minimumScrambleMoves
    let maximum = LIGHTS_OUT_CONFIG.maximumScrambleMoves
    let firstOdd = minimum % 2 == 0 ? minimum + 1 : minimum
    let lastOdd = maximum % 2 == 0 ? maximum - 1 : maximum
    if (lastOdd < firstOdd) lastOdd = firstOdd
    let targetMoves = firstOdd + 2 * context.random(0, Math.floor((lastOdd - firstOdd) / 2))
    while (_lightsOutScrambleMoves.length + 2 <= targetMoves) {
        // Applying the same move twice cancels exactly, preserving all 25 lit cells.
        _lightsOutScrambleMoves.push(12)
        lightsOutApplyCross(12)
        _lightsOutScrambleMoves.push(12)
        lightsOutApplyCross(12)
    }
}
function lightsOutGeneratePuzzle(context: GameContext) {
    let attempts = 0
    let litCount = 0
    while (attempts < 8) {
        lightsOutClearBoard()
        _lightsOutScrambleMoves = []
        let scrambleMoves = context.random(LIGHTS_OUT_CONFIG.minimumScrambleMoves, LIGHTS_OUT_CONFIG.maximumScrambleMoves)
        for (let move = 0; move < scrambleMoves; move++) {
            let cell = context.random(0, LIGHTS_OUT_CELL_COUNT - 1)
            _lightsOutScrambleMoves.push(cell)
            lightsOutApplyCross(cell)
        }
        litCount = lightsOutCountLit()
        attempts++
        if (litCount >= LIGHTS_OUT_CONFIG.minimumInitialLitCells) break
    }
    if (litCount < LIGHTS_OUT_CONFIG.minimumInitialLitCells) {
        lightsOutBuildGuaranteedFallback(context)
        litCount = lightsOutCountLit()
    }
    _lightsOutInitialLitCount = litCount
}
function lightsOutInit(context: GameContext, now: number) {
    lightsOutNormalizeConfig()
    lightsOutEnsureBoard()
    lightsOutGeneratePuzzle(context)
    _lightsOutCursor = 12
    _lightsOutCursorVisible = true
    _lightsOutNextBlinkAt = now + LIGHTS_OUT_CONFIG.cursorBlinkMs
    _lightsOutMoveCount = 0
    context.requestRender()
}
function lightsOutDispose(context: GameContext) {
    _lightsOutCursor = 12
    _lightsOutCursorVisible = true
    _lightsOutNextBlinkAt = 0
    _lightsOutMoveCount = 0
    lightsOutClearBoard()
}
function lightsOutUpdate(context: GameContext, now: number) {
    if (context.timeReached(_lightsOutNextBlinkAt)) {
        _lightsOutCursorVisible = !_lightsOutCursorVisible
        _lightsOutNextBlinkAt = now + LIGHTS_OUT_CONFIG.cursorBlinkMs
        context.requestRender()
    }
}
function lightsOutMoveCursor(direction: number) {
    _lightsOutCursor = (_lightsOutCursor + direction + LIGHTS_OUT_CELL_COUNT) % LIGHTS_OUT_CELL_COUNT
}
function lightsOutHandleInput(context: GameContext, button: number) {
    if (button == GAME_BUTTON_A) {
        lightsOutMoveCursor(-1)
        _lightsOutCursorVisible = true
        _lightsOutNextBlinkAt = context.now() + LIGHTS_OUT_CONFIG.cursorBlinkMs
        context.requestRender()
        return
    }
    if (button == GAME_BUTTON_B) {
        lightsOutMoveCursor(1)
        _lightsOutCursorVisible = true
        _lightsOutNextBlinkAt = context.now() + LIGHTS_OUT_CONFIG.cursorBlinkMs
        context.requestRender()
        return
    }
    if (button != GAME_BUTTON_AB) return
    lightsOutApplyCross(_lightsOutCursor)
    _lightsOutMoveCount++
    context.emit(GAME_EVENT_LIGHTS_OUT_TOGGLE, _lightsOutCursor, lightsOutCountLit())
    context.requestRender()
    if (lightsOutCountLit() == 0) {
        let reward = Math.max(10, LIGHTS_OUT_CONFIG.maximumScore - _lightsOutMoveCount * LIGHTS_OUT_CONFIG.scorePenaltyPerMove)
        context.addScore(reward)
        context.finish(true)
    }
}
function lightsOutHandleEvent(context: GameContext, eventType: number, value1: number, value2: number) { }
function lightsOutRender(context: GameContext) {
    for (let index = 0; index < LIGHTS_OUT_CELL_COUNT; index++) {
        let x = index % ENGINE_SCREEN_WIDTH
        let y = Math.floor(index / ENGINE_SCREEN_WIDTH)
        let isOn = _lightsOutBoard[index] == 1
        if (index == _lightsOutCursor && _lightsOutCursorVisible) isOn = !isOn
        context.renderer.setPixel(x, y, isOn)
    }
}
function lightsOutGetCursor(): number { return _lightsOutCursor }
function lightsOutGetMoves(): number { return _lightsOutMoveCount }
function lightsOutGetInitialLitCount(): number { return _lightsOutInitialLitCount }
function lightsOutGetScrambleMoveCount(): number { return _lightsOutScrambleMoves.length }
function lightsOutGetScrambleMove(index: number): number { return index >= 0 && index < _lightsOutScrambleMoves.length ? _lightsOutScrambleMoves[index] : -1 }
function lightsOutGetCell(index: number): number { return index >= 0 && index < LIGHTS_OUT_CELL_COUNT ? _lightsOutBoard[index] : 0 }
function lightsOutCreateModule(): EngineGame {
    return {
        id: 3, name: "LIGHTS OUT", init: lightsOutInit, update: lightsOutUpdate,
        handleInput: lightsOutHandleInput, handleEvent: lightsOutHandleEvent,
        render: lightsOutRender, dispose: lightsOutDispose
    }
}

// ============================================================================
// INCLUDED MODULE: game_maze.ts
// ============================================================================

// Echo Maze: iterative DFS generation, stackless farthest-cell search,
// expanded 2N+1 tile movement, rotating 5x5 viewport and persistent Echo memory.
interface MazeGameConfig {
    minimumDifficulty: number
    maximumDifficulty: number
    dfsStepsPerTick: number
    exitScanStepsPerTick: number
    progressRefreshMs: number
    playerBlinkMs: number
    echoPulseDurationMs: number
    echoRefreshMs: number
    echoRingWidthPercent: number
    forwardRepeatMs: number
    rememberedWallBrightness: number
    exitBrightness: number
    pointsPerDifficulty: number
}
let MAZE_CONFIG: MazeGameConfig = {
    minimumDifficulty: 1,
    maximumDifficulty: 9,
    dfsStepsPerTick: 96,
    exitScanStepsPerTick: 160,
    progressRefreshMs: 120,
    playerBlinkMs: 260,
    echoPulseDurationMs: 1200,
    echoRefreshMs: 60,
    echoRingWidthPercent: 45,
    forwardRepeatMs: 180,
    rememberedWallBrightness: 42,
    exitBrightness: 245,
    pointsPerDifficulty: 100
}

let MAZE_WALL_NORTH = 1
let MAZE_WALL_EAST = 2
let MAZE_WALL_SOUTH = 4
let MAZE_WALL_WEST = 8
let MAZE_WALL_MASK = 15
let MAZE_FLAG_DFS_VISITED = 16
let MAZE_PARENT_DIRECTION_SHIFT = 5
let MAZE_PARENT_DIRECTION_MASK = 96
let MAZE_FLAG_SCAN_VISITED = 128
let MAZE_DIR_NORTH = 0
let MAZE_DIR_EAST = 1
let MAZE_DIR_SOUTH = 2
let MAZE_DIR_WEST = 3
let MAZE_PHASE_DIFFICULTY = 0
let MAZE_PHASE_DFS = 1
let MAZE_PHASE_EXIT_SCAN = 2
let MAZE_PHASE_PLAYING = 3

let _mazeDifficulty = 1
let _mazePhase = MAZE_PHASE_DIFFICULTY
let _mazeSize = 10
let _mazeCellCount = 100
let _mazeStorage: Buffer = pins.createBuffer(0)
// Intersections are stored in a separate one-bit-per-corner bitmap.
let _mazeCornerExplored: Buffer = pins.createBuffer(0)
let _mazeDfsCurrent = 0
let _mazeDfsVisitedCount = 0
let _mazeDfsProcessSteps = 0
let _mazeExitScanCurrent = 0
let _mazeExitScanDepth = 0
let _mazeExitScanCount = 0
let _mazeExitScanProcessSteps = 0
let _mazeFarthestCell = 0
let _mazeFarthestDistance = 0
let _mazeExitCell = 0
let _mazeExitDiscovered = false
let _mazeExitDiscoveredAt = 0
let _mazeNextProgressRenderAt = 0
let _mazePlayerX = 0
let _mazePlayerY = 0
let _mazePlayerTileX = 1
let _mazePlayerTileY = 1
let _mazeHeading = MAZE_DIR_NORTH
let _mazeMoves = 0
let _mazeCursorVisible = true
let _mazeNextCursorBlinkAt = 0
let _mazeForwardRepeatAt = 0
let _mazeForwardHoldBlockedUntilRelease = false
let _mazeEchoActive = false
let _mazeEchoStartedAt = 0
let _mazeEchoUntil = 0
let _mazeNextEchoRenderAt = 0
let _mazeEchoCooldownAt = 0
let _mazeEchoOriginTileX = 1
let _mazeEchoOriginTileY = 1

function mazeNormalizeConfig() {
    MAZE_CONFIG.minimumDifficulty = Math.max(1, Math.min(9, Math.floor(MAZE_CONFIG.minimumDifficulty)))
    MAZE_CONFIG.maximumDifficulty = Math.max(MAZE_CONFIG.minimumDifficulty, Math.min(9, Math.floor(MAZE_CONFIG.maximumDifficulty)))
    MAZE_CONFIG.dfsStepsPerTick = Math.max(16, Math.min(256, Math.floor(MAZE_CONFIG.dfsStepsPerTick)))
    MAZE_CONFIG.exitScanStepsPerTick = Math.max(16, Math.min(512, Math.floor(MAZE_CONFIG.exitScanStepsPerTick)))
    MAZE_CONFIG.progressRefreshMs = Math.max(50, Math.min(1000, Math.floor(MAZE_CONFIG.progressRefreshMs)))
    MAZE_CONFIG.playerBlinkMs = Math.max(100, Math.min(1000, Math.floor(MAZE_CONFIG.playerBlinkMs)))
    MAZE_CONFIG.echoPulseDurationMs = Math.max(500, Math.min(1800, Math.floor(MAZE_CONFIG.echoPulseDurationMs)))
    MAZE_CONFIG.echoRefreshMs = Math.max(30, Math.min(200, Math.floor(MAZE_CONFIG.echoRefreshMs)))
    MAZE_CONFIG.echoRingWidthPercent = Math.max(25, Math.min(120, Math.floor(MAZE_CONFIG.echoRingWidthPercent)))
    MAZE_CONFIG.forwardRepeatMs = Math.max(100, Math.min(1000, Math.floor(MAZE_CONFIG.forwardRepeatMs)))
    MAZE_CONFIG.rememberedWallBrightness = Math.max(8, Math.min(100, Math.floor(MAZE_CONFIG.rememberedWallBrightness)))
    MAZE_CONFIG.exitBrightness = Math.max(100, Math.min(255, Math.floor(MAZE_CONFIG.exitBrightness)))
    MAZE_CONFIG.pointsPerDifficulty = Math.max(10, Math.min(1000, Math.floor(MAZE_CONFIG.pointsPerDifficulty)))
}
function mazeNormalizeDifficulty(difficulty: number): number {
    return Math.max(MAZE_CONFIG.minimumDifficulty, Math.min(MAZE_CONFIG.maximumDifficulty, Math.floor(difficulty)))
}
function mazeCalculateSize(difficulty: number): number {
    let level = mazeNormalizeDifficulty(difficulty)
    return Math.floor(10 + 11.25 * (level - 1) + 0.5)
}
function mazeEchoRadiusCells(difficulty: number): number {
    let level = mazeNormalizeDifficulty(difficulty)
    let radius = 4 - 3 * Math.sqrt((level - 1) / 8)
    return Math.max(1, Math.floor(radius + 0.5))
}
function mazeEchoDurationMs(): number { return MAZE_CONFIG.echoPulseDurationMs }
function mazeElapsedMs(now: number, then: number): number {
    let elapsed = (now - then) | 0
    return elapsed < 0 ? 0 : elapsed
}
function mazeEchoCooldownMs(difficulty: number): number {
    let level = mazeNormalizeDifficulty(difficulty)
    return Math.floor((2 + 8 * ((level - 1) / 8)) * 1000 + 0.5)
}
function mazeGetCellByte(index: number): number {
    if (index < 0 || index >= _mazeCellCount || _mazeStorage.length < _mazeCellCount) return MAZE_WALL_MASK
    return _mazeStorage.getNumber(NumberFormat.UInt8LE, index)
}
function mazeSetCellByte(index: number, value: number) {
    if (index < 0 || index >= _mazeCellCount || _mazeStorage.length < _mazeCellCount) return
    _mazeStorage.setNumber(NumberFormat.UInt8LE, index, value & 255)
}
function mazeExpandedSize(): number { return _mazeSize * 2 + 1 }
function mazeIsCornerTile(tileX: number, tileY: number): boolean { return tileX % 2 == 0 && tileY % 2 == 0 }
function mazeCornerIndex(tileX: number, tileY: number): number {
    return (tileY / 2) * (_mazeSize + 1) + tileX / 2
}
function mazeCornerIsExplored(tileX: number, tileY: number): boolean {
    if (!mazeTileIsValid(tileX, tileY) || !mazeIsCornerTile(tileX, tileY)) return false
    let index = mazeCornerIndex(tileX, tileY)
    let byteIndex = Math.floor(index / 8)
    if (byteIndex < 0 || byteIndex >= _mazeCornerExplored.length) return false
    return (_mazeCornerExplored.getNumber(NumberFormat.UInt8LE, byteIndex) & (1 << (index % 8))) != 0
}
function mazeMarkCornerExplored(tileX: number, tileY: number) {
    if (!mazeTileIsValid(tileX, tileY) || !mazeIsCornerTile(tileX, tileY)) return
    let index = mazeCornerIndex(tileX, tileY)
    let byteIndex = Math.floor(index / 8)
    if (byteIndex < 0 || byteIndex >= _mazeCornerExplored.length) return
    let bit = 1 << (index % 8)
    let value = _mazeCornerExplored.getNumber(NumberFormat.UInt8LE, byteIndex)
    if ((value & bit) == 0) _mazeCornerExplored.setNumber(NumberFormat.UInt8LE, byteIndex, value | bit)
}
function mazeGetExplorationOwner(tileX: number, tileY: number): number {
    if (!mazeTileIsValid(tileX, tileY)) return -1
    let xEven = tileX % 2 == 0
    let yEven = tileY % 2 == 0
    let cellX = 0
    let cellY = 0
    if (xEven && !yEven) {
        cellY = (tileY - 1) / 2
        let boundaryX = tileX / 2
        if (boundaryX <= 0) cellX = 0
        else if (boundaryX >= _mazeSize) cellX = _mazeSize - 1
        else cellX = boundaryX - 1
    } else if (!xEven && yEven) {
        cellX = (tileX - 1) / 2
        let boundaryY = tileY / 2
        if (boundaryY <= 0) cellY = 0
        else if (boundaryY >= _mazeSize) cellY = _mazeSize - 1
        else cellY = boundaryY - 1
    } else return -1
    return cellY * _mazeSize + cellX
}
function mazeGetExplorationBit(tileX: number, tileY: number): number {
    if (!mazeTileIsValid(tileX, tileY)) return 0
    let xEven = tileX % 2 == 0
    let yEven = tileY % 2 == 0
    if (xEven == yEven) return 0
    let cell = mazeGetExplorationOwner(tileX, tileY)
    if (cell < 0 || cell >= _mazeCellCount) return 0
    let direction = MAZE_DIR_NORTH
    if (xEven && !yEven) {
        let boundaryX = tileX / 2
        direction = boundaryX <= 0 ? MAZE_DIR_WEST : MAZE_DIR_EAST
    } else {
        let boundaryY = tileY / 2
        direction = boundaryY <= 0 ? MAZE_DIR_NORTH : MAZE_DIR_SOUTH
    }
    return mazeWallBit(direction) << 4
}
function mazeTileIsValid(tileX: number, tileY: number): boolean {
    let expandedSize = mazeExpandedSize()
    return tileX >= 0 && tileY >= 0 && tileX < expandedSize && tileY < expandedSize
}
function mazeTileIsExplored(tileX: number, tileY: number): boolean {
    if (!mazeTileIsValid(tileX, tileY) || !mazeIsWallTile(tileX, tileY)) return false
    if (mazeIsCornerTile(tileX, tileY)) return mazeCornerIsExplored(tileX, tileY)
    let cell = mazeGetExplorationOwner(tileX, tileY)
    let bit = mazeGetExplorationBit(tileX, tileY)
    return cell >= 0 && bit != 0 && (mazeGetCellByte(cell) & bit) != 0
}
function mazeMarkTileExplored(tileX: number, tileY: number) {
    if (!mazeTileIsValid(tileX, tileY) || !mazeIsWallTile(tileX, tileY)) return
    if (mazeIsCornerTile(tileX, tileY)) { mazeMarkCornerExplored(tileX, tileY); return }
    let cell = mazeGetExplorationOwner(tileX, tileY)
    let bit = mazeGetExplorationBit(tileX, tileY)
    if (cell < 0 || bit == 0) return
    let value = mazeGetCellByte(cell)
    if ((value & bit) == 0) mazeSetCellByte(cell, value | bit)
}
function mazeEchoTileInsideRadius(tileX: number, tileY: number, radiusSquared: number): boolean {
    let dx = tileX - _mazeEchoOriginTileX
    let dy = tileY - _mazeEchoOriginTileY
    return dx * dx + dy * dy <= radiusSquared
}
function mazeRevealEchoArea(revealRadius: number) {
    let radius = Math.max(0, Math.min(mazeEchoRadiusCells(_mazeDifficulty), revealRadius))
    let radiusTiles = radius * 2
    let radiusSquared = radiusTiles * radiusTiles
    let originCellX = Math.floor(_mazeEchoOriginTileX / 2)
    let originCellY = Math.floor(_mazeEchoOriginTileY / 2)
    let cellMargin = Math.ceil(radius) + 2
    let minCellX = Math.max(0, originCellX - cellMargin)
    let maxCellX = Math.min(_mazeSize - 1, originCellX + cellMargin)
    let minCellY = Math.max(0, originCellY - cellMargin)
    let maxCellY = Math.min(_mazeSize - 1, originCellY + cellMargin)
    for (let cellY = minCellY; cellY <= maxCellY; cellY++) {
        for (let cellX = minCellX; cellX <= maxCellX; cellX++) {
            let cell = cellY * _mazeSize + cellX
            let walls = mazeGetCellByte(cell) & MAZE_WALL_MASK
            let centerTileX = cellX * 2 + 1
            let centerTileY = cellY * 2 + 1
            if ((walls & MAZE_WALL_NORTH) != 0 && mazeEchoTileInsideRadius(centerTileX, centerTileY - 1, radiusSquared)) mazeMarkTileExplored(centerTileX, centerTileY - 1)
            if ((walls & MAZE_WALL_EAST) != 0 && mazeEchoTileInsideRadius(centerTileX + 1, centerTileY, radiusSquared)) mazeMarkTileExplored(centerTileX + 1, centerTileY)
            if ((walls & MAZE_WALL_SOUTH) != 0 && mazeEchoTileInsideRadius(centerTileX, centerTileY + 1, radiusSquared)) mazeMarkTileExplored(centerTileX, centerTileY + 1)
            if ((walls & MAZE_WALL_WEST) != 0 && mazeEchoTileInsideRadius(centerTileX - 1, centerTileY, radiusSquared)) mazeMarkTileExplored(centerTileX - 1, centerTileY)
            // Intersections are tracked independently in _mazeCornerExplored.
            if (mazeEchoTileInsideRadius(centerTileX - 1, centerTileY - 1, radiusSquared)) mazeMarkTileExplored(centerTileX - 1, centerTileY - 1)
            if (mazeEchoTileInsideRadius(centerTileX + 1, centerTileY - 1, radiusSquared)) mazeMarkTileExplored(centerTileX + 1, centerTileY - 1)
            if (mazeEchoTileInsideRadius(centerTileX - 1, centerTileY + 1, radiusSquared)) mazeMarkTileExplored(centerTileX - 1, centerTileY + 1)
            if (mazeEchoTileInsideRadius(centerTileX + 1, centerTileY + 1, radiusSquared)) mazeMarkTileExplored(centerTileX + 1, centerTileY + 1)
        }
    }
}
function mazeGetNeighbor(cell: number, direction: number): number {
    let x = cell % _mazeSize
    let y = Math.floor(cell / _mazeSize)
    if (direction == MAZE_DIR_NORTH) return y > 0 ? cell - _mazeSize : -1
    if (direction == MAZE_DIR_EAST) return x < _mazeSize - 1 ? cell + 1 : -1
    if (direction == MAZE_DIR_SOUTH) return y < _mazeSize - 1 ? cell + _mazeSize : -1
    return x > 0 ? cell - 1 : -1
}
function mazeWallBit(direction: number): number {
    if (direction == MAZE_DIR_NORTH) return MAZE_WALL_NORTH
    if (direction == MAZE_DIR_EAST) return MAZE_WALL_EAST
    if (direction == MAZE_DIR_SOUTH) return MAZE_WALL_SOUTH
    return MAZE_WALL_WEST
}
function mazeOppositeWallBit(direction: number): number {
    if (direction == MAZE_DIR_NORTH) return MAZE_WALL_SOUTH
    if (direction == MAZE_DIR_EAST) return MAZE_WALL_WEST
    if (direction == MAZE_DIR_SOUTH) return MAZE_WALL_NORTH
    return MAZE_WALL_EAST
}
function mazeGetDirectionOffsetX(direction: number): number {
    if (direction == MAZE_DIR_EAST) return 1
    if (direction == MAZE_DIR_WEST) return -1
    return 0
}
function mazeGetDirectionOffsetY(direction: number): number {
    if (direction == MAZE_DIR_SOUTH) return 1
    if (direction == MAZE_DIR_NORTH) return -1
    return 0
}
function mazeBeginGeneration(context: GameContext, now: number) {
    _mazeSize = mazeCalculateSize(_mazeDifficulty)
    _mazeCellCount = _mazeSize * _mazeSize
    if (_mazeStorage.length != _mazeCellCount) _mazeStorage = pins.createBuffer(_mazeCellCount)
    _mazeStorage.fill(MAZE_WALL_MASK)
    let cornerCount = (_mazeSize + 1) * (_mazeSize + 1)
    let cornerBytes = Math.ceil(cornerCount / 8)
    if (_mazeCornerExplored.length != cornerBytes) _mazeCornerExplored = pins.createBuffer(cornerBytes)
    _mazeCornerExplored.fill(0)
    _mazeDfsCurrent = 0
    _mazeDfsVisitedCount = 1
    _mazeDfsProcessSteps = 0
    mazeSetCellByte(0, MAZE_WALL_MASK | MAZE_FLAG_DFS_VISITED)
    _mazeExitScanCurrent = 0
    _mazeExitScanDepth = 0
    _mazeExitScanCount = 0
    _mazeExitScanProcessSteps = 0
    _mazeFarthestCell = 0
    _mazeFarthestDistance = 0
    _mazeExitCell = 0
    _mazeExitDiscovered = false
    _mazeExitDiscoveredAt = 0
    _mazePhase = MAZE_PHASE_DFS
    _mazeNextProgressRenderAt = now
    context.requestRender()
}
function mazeBeginExitScan() {
    _mazePhase = MAZE_PHASE_EXIT_SCAN
    _mazeExitScanCurrent = 0
    _mazeExitScanDepth = 0
    _mazeExitScanCount = 1
    _mazeExitScanProcessSteps = 0
    _mazeFarthestCell = 0
    _mazeFarthestDistance = 0
    mazeSetCellByte(0, mazeGetCellByte(0) | MAZE_FLAG_SCAN_VISITED)
}
function mazeProcessDfsNode(context: GameContext) {
    _mazeDfsProcessSteps++
    let current = _mazeDfsCurrent
    let currentByte = mazeGetCellByte(current)
    let startDirection = context.random(0, 3)
    let directionStep = context.random(0, 1) == 0 ? 1 : 3
    for (let attempt = 0; attempt < 4; attempt++) {
        let direction = (startDirection + attempt * directionStep) % 4
        let neighbor = mazeGetNeighbor(current, direction)
        if (neighbor < 0) continue
        let neighborByte = mazeGetCellByte(neighbor)
        if ((neighborByte & MAZE_FLAG_DFS_VISITED) != 0) continue
        mazeSetCellByte(current, (currentByte & ~mazeWallBit(direction)) | MAZE_FLAG_DFS_VISITED)
        let parentDirection = (direction + 2) % 4
        mazeSetCellByte(neighbor, (neighborByte & MAZE_WALL_MASK & ~mazeOppositeWallBit(direction)) |
            MAZE_FLAG_DFS_VISITED | (parentDirection << MAZE_PARENT_DIRECTION_SHIFT))
        _mazeDfsCurrent = neighbor
        _mazeDfsVisitedCount++
        return
    }
    if (current == 0) { mazeBeginExitScan(); return }
    let parentDirection = (currentByte & MAZE_PARENT_DIRECTION_MASK) >> MAZE_PARENT_DIRECTION_SHIFT
    let parentCell = mazeGetNeighbor(current, parentDirection)
    if (parentCell >= 0) _mazeDfsCurrent = parentCell
    else mazeBeginExitScan()
}
function mazeFinishGeneration(now: number) {
    _mazeExitCell = _mazeFarthestCell
    for (let cell = 0; cell < _mazeCellCount; cell++) mazeSetCellByte(cell, mazeGetCellByte(cell) & MAZE_WALL_MASK)
    _mazePhase = MAZE_PHASE_PLAYING
    _mazePlayerX = 0
    _mazePlayerY = 0
    _mazePlayerTileX = 1
    _mazePlayerTileY = 1
    let startWalls = mazeGetCellByte(0) & MAZE_WALL_MASK
    if ((startWalls & MAZE_WALL_EAST) == 0) _mazeHeading = MAZE_DIR_EAST
    else if ((startWalls & MAZE_WALL_SOUTH) == 0) _mazeHeading = MAZE_DIR_SOUTH
    else _mazeHeading = MAZE_DIR_EAST
    _mazeMoves = 0
    _mazeForwardRepeatAt = now + MAZE_CONFIG.forwardRepeatMs
    _mazeForwardHoldBlockedUntilRelease = true
    _mazeEchoActive = false
    _mazeEchoStartedAt = 0
    _mazeEchoUntil = 0
    _mazeNextEchoRenderAt = 0
    _mazeEchoCooldownAt = now
    _mazeExitDiscovered = false
    _mazeExitDiscoveredAt = 0
    _mazeEchoOriginTileX = 1
    _mazeEchoOriginTileY = 1
    _mazeCursorVisible = true
    _mazeNextCursorBlinkAt = 0
}
function mazeProcessExitScanNode(now: number) {
    _mazeExitScanProcessSteps++
    let current = _mazeExitScanCurrent
    let currentByte = mazeGetCellByte(current)
    for (let direction = 0; direction < 4; direction++) {
        if ((currentByte & mazeWallBit(direction)) != 0) continue
        let neighbor = mazeGetNeighbor(current, direction)
        if (neighbor < 0) continue
        let neighborByte = mazeGetCellByte(neighbor)
        if ((neighborByte & MAZE_FLAG_SCAN_VISITED) != 0) continue
        mazeSetCellByte(neighbor, neighborByte | MAZE_FLAG_SCAN_VISITED)
        _mazeExitScanCurrent = neighbor
        _mazeExitScanDepth++
        _mazeExitScanCount++
        if (_mazeExitScanDepth > _mazeFarthestDistance) {
            _mazeFarthestDistance = _mazeExitScanDepth
            _mazeFarthestCell = neighbor
        }
        return
    }
    if (current == 0) { mazeFinishGeneration(now); return }
    let parentDirection = (currentByte & MAZE_PARENT_DIRECTION_MASK) >> MAZE_PARENT_DIRECTION_SHIFT
    let parentCell = mazeGetNeighbor(current, parentDirection)
    if (parentCell < 0) { mazeFinishGeneration(now); return }
    _mazeExitScanCurrent = parentCell
    _mazeExitScanDepth = Math.max(0, _mazeExitScanDepth - 1)
}
function mazeGenerationProgress(): number {
    let totalSteps = Math.max(1, 2 * _mazeCellCount - 1)
    if (_mazePhase == MAZE_PHASE_DFS) return Math.min(1, _mazeDfsProcessSteps / totalSteps) * 0.75
    if (_mazePhase == MAZE_PHASE_EXIT_SCAN) return 0.75 + Math.min(1, _mazeExitScanProcessSteps / totalSteps) * 0.25
    return 1
}
function mazeInit(context: GameContext, now: number) {
    mazeNormalizeConfig()
    _mazeDifficulty = mazeNormalizeDifficulty(_mazeDifficulty)
    _mazePhase = MAZE_PHASE_DIFFICULTY
    _mazeEchoActive = false
    _mazeEchoStartedAt = 0
    _mazeEchoUntil = 0
    _mazeNextEchoRenderAt = 0
    _mazeEchoCooldownAt = now
    _mazeExitDiscovered = false
    _mazeExitDiscoveredAt = 0
    _mazeEchoOriginTileX = 1
    _mazeEchoOriginTileY = 1
    _mazePlayerX = 0
    _mazePlayerY = 0
    _mazePlayerTileX = 1
    _mazePlayerTileY = 1
    _mazeHeading = MAZE_DIR_NORTH
    _mazeMoves = 0
    _mazeForwardRepeatAt = now
    _mazeForwardHoldBlockedUntilRelease = false
    _mazeCursorVisible = true
    _mazeNextCursorBlinkAt = now + MAZE_CONFIG.playerBlinkMs
    _mazeNextProgressRenderAt = now
    context.requestRender()
}
function mazeDispose(context: GameContext) {
    _mazePhase = MAZE_PHASE_DIFFICULTY
    _mazeEchoActive = false
    _mazeEchoStartedAt = 0
    _mazeEchoUntil = 0
    _mazeNextEchoRenderAt = 0
    _mazeEchoCooldownAt = 0
    _mazeEchoOriginTileX = 1
    _mazeEchoOriginTileY = 1
    _mazeDfsCurrent = 0
    _mazeExitScanCurrent = 0
    _mazeExitScanDepth = 0
    _mazeExitScanCount = 0
    _mazeDfsProcessSteps = 0
    _mazeExitScanProcessSteps = 0
    _mazeForwardRepeatAt = 0
    _mazeForwardHoldBlockedUntilRelease = false
    _mazeCellCount = 0
    _mazeExitDiscovered = false
    _mazeExitDiscoveredAt = 0
    _mazeSize = 10
    _mazeStorage = pins.createBuffer(0)
    _mazeCornerExplored = pins.createBuffer(0)
}
function mazeRotate(context: GameContext, direction: number) {
    if (_mazePhase != MAZE_PHASE_PLAYING || direction == 0) return
    let turn = direction < 0 ? -1 : 1
    _mazeHeading = (_mazeHeading + turn + 4) % 4
    _mazeCursorVisible = true
    _mazeNextCursorBlinkAt = context.now() + MAZE_CONFIG.playerBlinkMs
    context.requestRender()
}
function mazeMoveForward(context: GameContext) {
    let nextTileX = _mazePlayerTileX + mazeGetDirectionOffsetX(_mazeHeading)
    let nextTileY = _mazePlayerTileY + mazeGetDirectionOffsetY(_mazeHeading)
    if (mazeIsWallTile(nextTileX, nextTileY)) {
        _mazeCursorVisible = true
        _mazeNextCursorBlinkAt = context.now() + MAZE_CONFIG.playerBlinkMs
        context.requestRender()
        return
    }
    _mazePlayerTileX = nextTileX
    _mazePlayerTileY = nextTileY
    _mazeMoves++
    _mazeCursorVisible = true
    _mazeNextCursorBlinkAt = context.now() + MAZE_CONFIG.playerBlinkMs
    if (_mazePlayerTileX % 2 == 1 && _mazePlayerTileY % 2 == 1) {
        _mazePlayerX = (_mazePlayerTileX - 1) / 2
        _mazePlayerY = (_mazePlayerTileY - 1) / 2
        let playerCell = _mazePlayerY * _mazeSize + _mazePlayerX
        if (playerCell == _mazeExitCell) {
            context.addScore(_mazeDifficulty * MAZE_CONFIG.pointsPerDifficulty)
            context.finish(true)
            return
        }
    }
    context.requestRender()
}
function mazeActivateEcho(context: GameContext, now: number) {
    if (_mazePhase != MAZE_PHASE_PLAYING || !context.timeReached(_mazeEchoCooldownAt)) return
    _mazeEchoActive = true
    _mazeEchoStartedAt = now
    _mazeEchoUntil = (now + mazeEchoDurationMs()) | 0
    _mazeNextEchoRenderAt = (now + MAZE_CONFIG.echoRefreshMs) | 0
    _mazeEchoCooldownAt = (now + mazeEchoCooldownMs(_mazeDifficulty)) | 0
    _mazeEchoOriginTileX = _mazePlayerTileX
    _mazeEchoOriginTileY = _mazePlayerTileY
    context.requestRender()
}
function mazeUpdateExitDiscovery(now: number) {
    if (_mazeExitDiscovered || !_mazeEchoActive) return
    let exitTileX = (_mazeExitCell % _mazeSize) * 2 + 1
    let exitTileY = Math.floor(_mazeExitCell / _mazeSize) * 2 + 1
    let dx = exitTileX - _mazeEchoOriginTileX
    let dy = exitTileY - _mazeEchoOriginTileY
    let distance = Math.sqrt(dx * dx + dy * dy) / 2
    let radius = mazeEchoRadiusCells(_mazeDifficulty)
    if (distance > radius) return
    let age = mazeElapsedMs(now, _mazeEchoStartedAt)
    let arrivalMs = Math.floor(distance * mazeEchoDurationMs() / radius)
    if (age >= arrivalMs) { _mazeExitDiscovered = true; _mazeExitDiscoveredAt = now }
}
function mazeUpdateContinuousForward(context: GameContext, now: number) {
    let bothButtonsDown = input.buttonIsPressed(Button.AB)
    if (_mazeForwardHoldBlockedUntilRelease) {
        if (!bothButtonsDown) {
            _mazeForwardHoldBlockedUntilRelease = false
            _mazeForwardRepeatAt = now + MAZE_CONFIG.forwardRepeatMs
        }
        return
    }
    if (bothButtonsDown && context.timeReached(_mazeForwardRepeatAt)) {
        mazeMoveForward(context)
        _mazeForwardRepeatAt = now + MAZE_CONFIG.forwardRepeatMs
    }
}
function mazeExitBeaconBrightness(now: number): number {
    let phase = mazeElapsedMs(now, _mazeExitDiscoveredAt) % 1200
    return (phase < 150 || (phase >= 270 && phase < 420)) ? MAZE_CONFIG.exitBrightness : 0
}
function mazeHandleInput(context: GameContext, button: number) {
    if (_mazePhase == MAZE_PHASE_DIFFICULTY) {
        if (button == GAME_BUTTON_A) {
            _mazeDifficulty = Math.max(MAZE_CONFIG.minimumDifficulty, _mazeDifficulty - 1)
            context.requestRender()
        } else if (button == GAME_BUTTON_B) {
            _mazeDifficulty = Math.min(MAZE_CONFIG.maximumDifficulty, _mazeDifficulty + 1)
            context.requestRender()
        } else if (button == GAME_BUTTON_AB) {
            _mazeForwardHoldBlockedUntilRelease = true
            mazeBeginGeneration(context, context.now())
        }
        return
    }
    if (_mazePhase != MAZE_PHASE_PLAYING) return
    if (button == GAME_BUTTON_A) mazeRotate(context, -1)
    else if (button == GAME_BUTTON_B) mazeRotate(context, 1)
    else if (button == GAME_BUTTON_AB) {
        mazeMoveForward(context)
        _mazeForwardHoldBlockedUntilRelease = false
        _mazeForwardRepeatAt = context.now() + MAZE_CONFIG.forwardRepeatMs
    }
}
function mazeUpdate(context: GameContext, now: number) {
    if (_mazePhase == MAZE_PHASE_DFS) {
        let steps = MAZE_CONFIG.dfsStepsPerTick
        while (steps > 0 && _mazePhase == MAZE_PHASE_DFS) { mazeProcessDfsNode(context); steps-- }
    }
    if (_mazePhase == MAZE_PHASE_EXIT_SCAN) {
        let steps = MAZE_CONFIG.exitScanStepsPerTick
        while (steps > 0 && _mazePhase == MAZE_PHASE_EXIT_SCAN) { mazeProcessExitScanNode(now); steps-- }
        if (_mazePhase == MAZE_PHASE_PLAYING) context.requestRender()
    }
    if (_mazePhase == MAZE_PHASE_DIFFICULTY || _mazePhase == MAZE_PHASE_DFS || _mazePhase == MAZE_PHASE_EXIT_SCAN) {
        if (context.timeReached(_mazeNextProgressRenderAt)) {
            _mazeNextProgressRenderAt = now + MAZE_CONFIG.progressRefreshMs
            context.requestRender()
        }
        if (_mazePhase == MAZE_PHASE_DIFFICULTY && context.timeReached(_mazeNextCursorBlinkAt)) {
            _mazeCursorVisible = !_mazeCursorVisible
            _mazeNextCursorBlinkAt = now + MAZE_CONFIG.playerBlinkMs
            context.requestRender()
        }
        return
    }
    if (_mazePhase == MAZE_PHASE_PLAYING) {
        mazeUpdateContinuousForward(context, now)
        if (!context.isRunning()) return
        if (context.timeReached(_mazeNextCursorBlinkAt)) {
            _mazeCursorVisible = !_mazeCursorVisible
            _mazeNextCursorBlinkAt = now + MAZE_CONFIG.playerBlinkMs
            context.requestRender()
        }
        if (_mazeEchoActive) {
            mazeUpdateExitDiscovery(now)
            if (context.timeReached(_mazeEchoUntil)) {
                mazeRevealEchoArea(mazeEchoRadiusCells(_mazeDifficulty))
                _mazeEchoActive = false
                context.requestRender()
            } else if (context.timeReached(_mazeNextEchoRenderAt)) {
                let age = mazeElapsedMs(now, _mazeEchoStartedAt)
                let duration = mazeEchoDurationMs()
                let radius = mazeEchoRadiusCells(_mazeDifficulty)
                let waveRadius = Math.min(radius, age * radius / duration)
                mazeRevealEchoArea(waveRadius)
                _mazeNextEchoRenderAt = now + MAZE_CONFIG.echoRefreshMs
                context.requestRender()
            }
        }
        if (!_mazeEchoActive && context.timeReached(_mazeEchoCooldownAt)) mazeActivateEcho(context, now)
    }
}
function mazeIsWallTile(tileX: number, tileY: number): boolean {
    let expandedSize = _mazeSize * 2 + 1
    if (tileX < 0 || tileY < 0 || tileX >= expandedSize || tileY >= expandedSize) return true
    let xEven = tileX % 2 == 0
    let yEven = tileY % 2 == 0
    if (xEven && yEven) return true
    if (!xEven && !yEven) return false
    if (xEven) {
        let boundaryX = tileX / 2
        let cellY = Math.floor(tileY / 2)
        if (boundaryX <= 0 || boundaryX >= _mazeSize) return true
        let leftCell = cellY * _mazeSize + boundaryX - 1
        return (mazeGetCellByte(leftCell) & MAZE_WALL_EAST) != 0
    }
    let cellX = Math.floor(tileX / 2)
    let boundaryY = tileY / 2
    if (boundaryY <= 0 || boundaryY >= _mazeSize) return true
    let upperCell = (boundaryY - 1) * _mazeSize + cellX
    return (mazeGetCellByte(upperCell) & MAZE_WALL_SOUTH) != 0
}
function mazeEchoBrightness(tileX: number, tileY: number, now: number): number {
    if (!_mazeEchoActive || !mazeTileIsValid(tileX, tileY) || !mazeIsWallTile(tileX, tileY)) return 0
    let dx = tileX - _mazeEchoOriginTileX
    let dy = tileY - _mazeEchoOriginTileY
    let distance = Math.sqrt(dx * dx + dy * dy) / 2
    let radius = mazeEchoRadiusCells(_mazeDifficulty)
    if (distance > radius) return 0
    let age = mazeElapsedMs(now, _mazeEchoStartedAt)
    let duration = mazeEchoDurationMs()
    if (age >= duration) return 0
    let waveRadius = age * radius / duration
    let ringWidth = MAZE_CONFIG.echoRingWidthPercent / 100
    let difference = Math.abs(distance - waveRadius)
    if (difference > ringWidth) return 0
    let crest = 1 - difference / ringWidth
    let brightness = 70 + Math.floor(crest * 185)
    if (distance < waveRadius) brightness = Math.floor(brightness * 0.78)
    let endFadeMs = Math.min(500, Math.floor(duration * 0.18))
    if (age > duration - endFadeMs) {
        let floorBrightness = MAZE_CONFIG.rememberedWallBrightness + 1
        let fade = (duration - age) / endFadeMs
        brightness = floorBrightness + Math.floor((brightness - floorBrightness) * fade)
    }
    brightness = Math.max(MAZE_CONFIG.rememberedWallBrightness + 1, brightness)
    return Math.max(0, Math.min(255, brightness))
}
function mazeViewportOffsetX(screenDx: number, screenDy: number): number {
    if (_mazeHeading == MAZE_DIR_NORTH) return screenDx
    if (_mazeHeading == MAZE_DIR_EAST) return -screenDy
    if (_mazeHeading == MAZE_DIR_SOUTH) return -screenDx
    return screenDy
}
function mazeViewportOffsetY(screenDx: number, screenDy: number): number {
    if (_mazeHeading == MAZE_DIR_NORTH) return screenDy
    if (_mazeHeading == MAZE_DIR_EAST) return screenDx
    if (_mazeHeading == MAZE_DIR_SOUTH) return -screenDy
    return -screenDx
}
function mazeRenderDifficulty(context: GameContext) {
    for (let level = 1; level <= 9; level++) {
        let x = 1 + (level - 1) % 3
        let y = 1 + Math.floor((level - 1) / 3)
        let available = level >= MAZE_CONFIG.minimumDifficulty && level <= MAZE_CONFIG.maximumDifficulty
        let brightness = available ? (level == _mazeDifficulty ? (_mazeCursorVisible ? 255 : 80) : 28) : 5
        context.renderer.setPixelBrightness(x, y, brightness)
    }
}
function mazeRenderGeneration(context: GameContext) {
    let progress = mazeGenerationProgress()
    let lit = Math.max(1, Math.min(5, Math.floor(progress * 5) + 1))
    for (let x = 0; x < 5; x++) context.renderer.setPixelBrightness(x, 2, x < lit ? 180 : 12)
    if (_mazePhase == MAZE_PHASE_DFS) context.renderer.setPixelBrightness(2, 1, 255)
    else context.renderer.setPixelBrightness(2, 3, 255)
}
function mazeRender(context: GameContext) {
    if (_mazePhase == MAZE_PHASE_DIFFICULTY) { mazeRenderDifficulty(context); return }
    if (_mazePhase == MAZE_PHASE_DFS || _mazePhase == MAZE_PHASE_EXIT_SCAN) { mazeRenderGeneration(context); return }
    let now = context.now()
    let centerTileX = _mazePlayerTileX
    let centerTileY = _mazePlayerTileY
    let exitTileX = (_mazeExitCell % _mazeSize) * 2 + 1
    let exitTileY = Math.floor(_mazeExitCell / _mazeSize) * 2 + 1
    for (let screenY = 0; screenY < ENGINE_SCREEN_HEIGHT; screenY++) {
        for (let screenX = 0; screenX < ENGINE_SCREEN_WIDTH; screenX++) {
            let screenDx = screenX - 2
            let screenDy = screenY - 2
            let tileX = centerTileX + mazeViewportOffsetX(screenDx, screenDy)
            let tileY = centerTileY + mazeViewportOffsetY(screenDx, screenDy)
            if (screenX == 2 && screenY == 2) {
                context.renderer.setPixelBrightness(screenX, screenY, _mazeCursorVisible ? 255 : 0)
                continue
            }
            if (_mazeExitDiscovered && tileX == exitTileX && tileY == exitTileY) {
                context.renderer.setPixelBrightness(screenX, screenY, mazeExitBeaconBrightness(now))
                continue
            }
            if (!mazeIsWallTile(tileX, tileY)) {
                context.renderer.setPixelBrightness(screenX, screenY, 0)
                continue
            }
            let echoBrightness = mazeEchoBrightness(tileX, tileY, now)
            if (echoBrightness > 0) mazeMarkTileExplored(tileX, tileY)
            let brightness = echoBrightness
            if (brightness <= 0 && mazeTileIsExplored(tileX, tileY)) brightness = MAZE_CONFIG.rememberedWallBrightness
            context.renderer.setPixelBrightness(screenX, screenY, brightness)
        }
    }
}
function mazeGetDifficulty(): number { return _mazeDifficulty }
function mazeGetSize(): number { return _mazeSize }
function mazeGetEchoRadius(): number { return mazeEchoRadiusCells(_mazeDifficulty) }
function mazeGetEchoCooldownMs(): number { return mazeEchoCooldownMs(_mazeDifficulty) }
function mazeGetEchoActive(): boolean { return _mazeEchoActive }
function mazeGetPhase(): number { return _mazePhase }
function mazeGetPlayerX(): number { return _mazePlayerX }
function mazeGetPlayerY(): number { return _mazePlayerY }
function mazeGetPlayerTileX(): number { return _mazePlayerTileX }
function mazeGetPlayerTileY(): number { return _mazePlayerTileY }
function mazeGetHeading(): number { return _mazeHeading }
function mazeGetExitCell(): number { return _mazeExitCell }
function mazeGetMoveCount(): number { return _mazeMoves }
function mazeGetDfsVisitedCount(): number { return _mazeDfsVisitedCount }
function mazeGetBfsProcessedCount(): number { return _mazeExitScanCount }
function mazeGetExitScanCount(): number { return _mazeExitScanCount }
function mazeGetBufferBytes(): number { return _mazeStorage.length + _mazeCornerExplored.length }
function mazeGetExitDiscovered(): boolean { return _mazeExitDiscovered }
function mazeGetEchoCooldownAt(): number { return _mazeEchoCooldownAt }
function mazeIsExplored(tileX: number, tileY: number): boolean { return mazeTileIsExplored(tileX, tileY) }
function mazeGetWallBits(cell: number): number { return mazeGetCellByte(cell) & MAZE_WALL_MASK }
function mazeCreateModule(): EngineGame {
    return {
        id: 4, name: "ECHO MAZE", init: mazeInit, update: mazeUpdate,
        handleInput: mazeHandleInput,
        handleEvent: function (context: GameContext, eventType: number, value1: number, value2: number) { },
        render: mazeRender, dispose: mazeDispose
    }
}

// ============================================================================
// INCLUDED MODULE: game_registry.ts
// ============================================================================

function registerBuiltInGames() {
    engineRegisterContextGame(dodgeCreateModule())
    engineRegisterContextGame(shooterCreateModule())
    engineRegisterContextGame(lightsOutCreateModule())
    engineRegisterContextGame(mazeCreateModule())
}

// ============================================================================
// INCLUDED MODULE: input.ts
// ============================================================================

// Inputs are dispatched on the physical down edge. Individual button events
// are retained only as a fallback for taps shorter than the polling interval.
function inputElapsed(now: number, then: number): number { return (now - then) | 0 }
function inputClearPending() {
    _inputPendingA = false
    _inputPendingB = false
    _inputPendingAAt = 0
    _inputPendingBAt = 0
}
function inputDispatchSingle(button: number) {
    if (_inputChordActive) return
    if (button == GAME_BUTTON_A) {
        let held = input.buttonIsPressed(Button.A)
        engineHandleButton(GAME_BUTTON_A)
        if (held) {
            _inputCommittedA = true
            _inputSingleCommittedDuringHold = true
        }
    } else if (button == GAME_BUTTON_B) {
        let held = input.buttonIsPressed(Button.B)
        engineHandleButton(GAME_BUTTON_B)
        if (held) {
            _inputCommittedB = true
            _inputSingleCommittedDuringHold = true
        }
    }
}
function inputQueuePolledButton(button: number, now: number) {
    if (_inputChordActive) return
    if (button == GAME_BUTTON_A) {
        if (_inputPendingA) {
            _inputPendingA = false
            inputDispatchSingle(GAME_BUTTON_A)
        }
        if (_inputPendingB) {
            _inputPendingB = false
            inputDispatchSingle(GAME_BUTTON_B)
        }
        _inputPendingA = true
        _inputPendingAAt = now
    } else if (button == GAME_BUTTON_B) {
        if (_inputPendingB) {
            _inputPendingB = false
            inputDispatchSingle(GAME_BUTTON_B)
        }
        if (_inputPendingA) {
            _inputPendingA = false
            inputDispatchSingle(GAME_BUTTON_A)
        }
        _inputPendingB = true
        _inputPendingBAt = now
    }
}
function inputProcessPending(now: number) {
    if (_inputChordActive) return
    if (_inputPendingA && inputElapsed(now, _inputPendingAAt) >= INPUT_CHORD_GRACE_MS) {
        _inputPendingA = false
        _inputPendingAAt = 0
        inputDispatchSingle(GAME_BUTTON_A)
    }
    if (_inputPendingB && inputElapsed(now, _inputPendingBAt) >= INPUT_CHORD_GRACE_MS) {
        _inputPendingB = false
        _inputPendingBAt = 0
        inputDispatchSingle(GAME_BUTTON_B)
    }
}
function inputDispatchChordAt(now: number, fromPlatformEvent: boolean) {
    // The polled down-edge path wins. Consume the matching release-based event.
    if (fromPlatformEvent && _inputPolledChordEventPending) {
        if (inputElapsed(now, _inputPolledChordEventUntil) < 0) {
            _inputPolledChordEventPending = false
            return
        }
        _inputPolledChordEventPending = false
    }
    if (_inputChordActive) return

    // Do not turn a second press into a chord after a single action was already
    // committed while its button was held. The marker survives briefly after
    // release because MakeCode reports Button.AB at gesture completion.
    if (fromPlatformEvent && (_inputSingleCommittedDuringHold || _inputCommittedA || _inputCommittedB)) return
    if (_inputChordLockSet && inputElapsed(now, _inputChordLockUntil) < 0) return

    inputClearPending()
    _inputChordActive = true
    _inputChordLockSet = true
    _inputChordLockUntil = (now + INPUT_CHORD_SUPPRESSION_MS) | 0
    _inputCommittedA = true
    _inputCommittedB = true
    _inputSingleCommittedDuringHold = false
    _inputChordStartedAt = now
    _inputChordLongHandled = false

    if (!fromPlatformEvent) {
        _inputPolledChordEventPending = true
        _inputPolledChordEventUntil = (now + INPUT_PLATFORM_CHORD_EVENT_DEDUPE_MS) | 0
    }
    // Defer A+B until release so a long chord can exit Games safely.
}
function inputDispatchChord() { inputDispatchChordAt(control.millis(), true) }
function inputUpdateChordLock(now: number) {
    if (!_gamesAppActive) return
    let aDown = input.buttonIsPressed(Button.A)
    let bDown = input.buttonIsPressed(Button.B)

    // Consume the A+B chord used by the OS to enter Games.
    if (_gamesInputRequireRelease) {
        _inputPreviousA = aDown
        _inputPreviousB = bDown
        if (!aDown && !bDown) _gamesInputRequireRelease = false
        return
    }
    let newA = aDown && !_inputPreviousA
    let newB = bDown && !_inputPreviousB

    if (newA) { _inputObservedA = true; _inputObservedAAt = now }
    if (newB) { _inputObservedB = true; _inputObservedBAt = now }

    // Expire stale event-deduplication markers after their button is released.
    if (!aDown && _inputObservedA && inputElapsed(now, _inputObservedAAt) > 1000) _inputObservedA = false
    if (!bDown && _inputObservedB && inputElapsed(now, _inputObservedBAt) > 1000) _inputObservedB = false
    if (_inputPolledChordEventPending) {
        // A+B's platform event is release-based. Keep its deduplication window
        // alive for the entire hold, then allow a short release-settling window.
        if (_inputChordActive && (aDown || bDown)) {
            _inputPolledChordEventUntil = (now + INPUT_PLATFORM_CHORD_EVENT_DEDUPE_MS) | 0
        } else if (inputElapsed(now, _inputPolledChordEventUntil) >= 0) {
            _inputPolledChordEventPending = false
        }
    }

    // A new gesture after a neutral sample must not inherit a previous single's
    // late-chord protection. A second press while the first is held does.
    if ((newA || newB) && !_inputPreviousA && !_inputPreviousB) _inputSingleCommittedDuringHold = false

    if (_inputChordActive) {
        if (aDown || bDown) {
            _inputChordLockUntil = (now + INPUT_CHORD_SUPPRESSION_MS) | 0
            if (
                aDown && bDown &&
                !_inputChordLongHandled &&
                engineGetCurrentScreen() == ENGINE_SCREEN_MENU &&
                inputElapsed(now, _inputChordStartedAt) >= INPUT_APP_EXIT_LONG_MS
            ) {
                _inputChordLongHandled = true
                if (_gamesExitHandlerRegistered) {
                    // Defer shutdown until engineTick() completes so the OS
                    // menu is the final renderer for this transition.
                    _gamesExitPending = true
                    return
                }
            }
        } else if (inputElapsed(now, _inputChordLockUntil) >= 0) {
            _inputChordActive = false
            _inputChordLockSet = false
            _inputCommittedA = false
            _inputCommittedB = false
            if (!_inputChordLongHandled) engineHandleButton(GAME_BUTTON_AB)
            _inputChordLongHandled = false
        }
        _inputPreviousA = aDown
        _inputPreviousB = bDown
        return
    }

    if (!aDown) _inputCommittedA = false
    if (!bDown) _inputCommittedB = false
    if (aDown || bDown) _inputSingleCommitHoldUntil = (now + INPUT_CHORD_SUPPRESSION_MS) | 0
    else if (_inputSingleCommittedDuringHold && inputElapsed(now, _inputSingleCommitHoldUntil) >= 0) _inputSingleCommittedDuringHold = false

    if (aDown && bDown) {
        // Include one polling interval in the window to compensate for edge
        // sampling. A pending single outside that window is already committed
        // as an ordinary action and cannot be upgraded to a chord.
        let sampledChordWindowMs = INPUT_CHORD_GRACE_MS + ENGINE_CONFIG.tickMs
        let pendingAWithinGrace = !_inputPendingA || inputElapsed(now, _inputPendingAAt) < sampledChordWindowMs
        let pendingBWithinGrace = !_inputPendingB || inputElapsed(now, _inputPendingBAt) < sampledChordWindowMs
        if (!_inputCommittedA && !_inputCommittedB && pendingAWithinGrace && pendingBWithinGrace) {
            inputDispatchChordAt(now, false)
        } else {
            if (newA && !_inputCommittedA) inputQueuePolledButton(GAME_BUTTON_A, now)
            if (newB && !_inputCommittedB) inputQueuePolledButton(GAME_BUTTON_B, now)
        }
    } else {
        if (newA) inputQueuePolledButton(GAME_BUTTON_A, now)
        if (newB) inputQueuePolledButton(GAME_BUTTON_B, now)
    }
    _inputPreviousA = aDown
    _inputPreviousB = bDown
}
function inputHandleSingleButtonEvent(button: number) {
    if (!_gamesAppActive || _gamesInputRequireRelease) return
    let now = control.millis()
    // If polling saw this press, its down-edge action or pending tap is already
    // accounted for. Consume the release-based event at any reasonable age.
    if (button == GAME_BUTTON_A && _inputObservedA) {
        let ageA = inputElapsed(now, _inputObservedAAt)
        _inputObservedA = false
        if (ageA >= 0) return
    } else if (button == GAME_BUTTON_B && _inputObservedB) {
        let ageB = inputElapsed(now, _inputObservedBAt)
        _inputObservedB = false
        if (ageB >= 0) return
    }
    if (_inputChordActive || (_inputChordLockSet && inputElapsed(now, _inputChordLockUntil) < 0)) return
    if (button == GAME_BUTTON_A) {
        // Preserve consecutive fallback taps that both occur between polls.
        if (_inputPendingA) {
            _inputPendingA = false
            inputDispatchSingle(GAME_BUTTON_A)
        }
        _inputPendingA = true
        _inputPendingAAt = now
    } else if (button == GAME_BUTTON_B) {
        if (_inputPendingB) {
            _inputPendingB = false
            inputDispatchSingle(GAME_BUTTON_B)
        }
        _inputPendingB = true
        _inputPendingBAt = now
    }
}

input.onButtonPressed(Button.A, function () {
    if (_gamesAppActive) inputHandleSingleButtonEvent(GAME_BUTTON_A)
})
input.onButtonPressed(Button.B, function () {
    if (_gamesAppActive) inputHandleSingleButtonEvent(GAME_BUTTON_B)
})
input.onButtonPressed(Button.AB, function () {
    if (_gamesAppActive && !_gamesInputRequireRelease) inputDispatchChord()
})

// Public lifecycle used by the operating-system application manager.
function gamesAppSetExitHandler(handler: () => void) {
    if (typeof handler == "function") {
        _gamesExitHandler = handler
        _gamesExitHandlerRegistered = true
    }
}

function gamesAppStart() {
    engineEnsureInitialized(control.millis())
    if (_engineScreen != ENGINE_SCREEN_MENU) engineReturnToMenu()
    inputClearPending()
    _inputChordActive = false
    _inputChordLockSet = false
    _inputCommittedA = false
    _inputCommittedB = false
    _inputSingleCommittedDuringHold = false
    _inputPolledChordEventPending = false
    _inputChordLongHandled = false
    _gamesExitPending = false
    _gamesInputRequireRelease = true
    _inputPreviousA = input.buttonIsPressed(Button.A)
    _inputPreviousB = input.buttonIsPressed(Button.B)
    _gamesAppActive = true
    rendererInvalidateCache()
    engineRequestRedraw()
}

function gamesAppUpdate(now: number) {
    if (!_gamesAppActive) return
    engineTick(now)

    if (_gamesExitPending) {
        _gamesExitPending = false
        const handler: () => void = _gamesExitHandler
        gamesAppStop()
        if (_gamesExitHandlerRegistered) handler()
    }
}

function gamesAppStop() {
    if (!_gamesAppActive) return
    _gamesAppActive = false
    _gamesExitPending = false
    inputClearPending()
    if (_engineScreen == ENGINE_SCREEN_RUNNING) engineReturnToMenu()
    entityPoolClear()
    eventBusClear()
    basic.clearScreen()
}
