import { Vector2, Vector3 } from 'three'
import { VehicleEntityStats } from '../../../cfg/GameStatsCfg'
import { DeselectAll, SelectionChanged, UpdateRadarEntityEvent } from '../../../event/LocalEvents'
import { ITEM_ACTION_RANGE_SQ, NATIVE_UPDATE_INTERVAL, TILESIZE } from '../../../params'
import { WorldManager } from '../../WorldManager'
import { ANIM_ENTITY_ACTIVITY, AnimEntityActivity, RAIDER_ACTIVITY, RaiderActivity, ROCK_MONSTER_ACTIVITY } from '../anim/AnimationActivity'
import { EntityStep } from '../EntityStep'
import { EntityType } from '../EntityType'
import { Job, JobFulfiller } from '../job/Job'
import { JOB_STATE } from '../job/JobState'
import { ManVehicleJob } from '../job/ManVehicleJob'
import { MoveJob } from '../job/MoveJob'
import { Surface } from '../../terrain/Surface'
import { TerrainPath } from '../../terrain/TerrainPath'
import { MaterialEntity } from '../material/MaterialEntity'
import { MOVE_STATE, MoveState } from '../MoveState'
import { PathTarget } from '../PathTarget'
import { Raider } from '../raider/Raider'
import { RAIDER_TOOL } from '../raider/RaiderTool'
import { RAIDER_TRAINING, RaiderTraining } from '../raider/RaiderTraining'
import { Updatable } from '../Updateable'
import { HealthComponent } from '../../component/HealthComponent'
import { GameEntity } from '../../ECS'
import { BeamUpComponent } from '../../component/BeamUpComponent'
import { SelectionFrameComponent } from '../../component/SelectionFrameComponent'
import { AnimatedSceneEntity } from '../../../scene/AnimatedSceneEntity'
import { PositionComponent } from '../../component/PositionComponent'
import { ResourceManager } from '../../../resource/ResourceManager'
import { AnimatedSceneEntityComponent } from '../../component/AnimatedSceneEntityComponent'
import { VehicleUpgrade, VehicleUpgrades } from './VehicleUpgrade'
import { SceneAudioRemoveEvent, WorldLocationEvent } from '../../../event/WorldEvents'
import { PRIORITY_IDENTIFIER } from '../job/PriorityIdentifier'
import { RockMonsterBehaviorComponent } from '../../component/RockMonsterBehaviorComponent'
import { LastWillComponent } from '../../component/LastWillComponent'
import { RAIDER_SCARE_RANGE, RaiderScareComponent } from '../../component/RaiderScareComponent'
import { MonsterStatsComponent } from '../../component/MonsterStatsComponent'
import { EventKey } from '../../../event/EventKeyEnum'
import { ScannerComponent } from '../../component/ScannerComponent'
import { MAP_MARKER_CHANGE, MAP_MARKER_TYPE, MapMarkerComponent } from '../../component/MapMarkerComponent'
import { GameConfig } from '../../../cfg/GameConfig'
import { EventBroker } from '../../../event/EventBroker'
import { GameState } from '../GameState'
import { TooltipComponent } from '../../component/TooltipComponent'
import { TooltipSpriteBuilder } from '../../../resource/TooltipSpriteBuilder'
import { LaserBeamTurretComponent } from '../../component/LaserBeamTurretComponent'
import { MaterialSpawner } from '../../factory/MaterialSpawner'
import { MovableStatsComponent } from '../../component/MovableStatsComponent'
import { PRNG } from '../../factory/PRNG'
import { SaveGameManager } from '../../../resource/SaveGameManager'
import { PathFinder } from '../../terrain/PathFinder'

export class VehicleEntity implements Updatable, JobFulfiller {
    readonly entityType: EntityType
    readonly worldMgr: WorldManager
    readonly entity: GameEntity
    currentPath: TerrainPath | undefined
    level: number = 0
    job: Job | undefined
    followUpJob: Job | undefined
    workAudioId: number | undefined
    stats: VehicleEntityStats
    sceneEntity: AnimatedSceneEntity
    driver: Raider | undefined
    callManJob: ManVehicleJob | undefined
    engineSoundId: number | undefined
    carriedItems: Set<MaterialEntity> = new Set()
    carriedVehicle: VehicleEntity | undefined
    upgrades: Set<VehicleUpgrade> = new Set()
    loadItemDelayMs: number = 0
    upgrading: boolean = false
    portering: boolean = false
    carriedBy: GameEntity | undefined

    constructor(entityType: EntityType, worldMgr: WorldManager, stats: VehicleEntityStats, aeNames: string[], readonly driverActivityStand: RaiderActivity | AnimEntityActivity = ANIM_ENTITY_ACTIVITY.stand, readonly driverActivityRoute: RaiderActivity | AnimEntityActivity = ANIM_ENTITY_ACTIVITY.stand) {
        this.entityType = entityType
        this.worldMgr = worldMgr
        this.stats = stats
        this.entity = this.worldMgr.ecs.addEntity()
        this.sceneEntity = new AnimatedSceneEntity()
        this.sceneEntity.flipCamera = true // XXX Why is this needed for vehicles and not pilot?
        for (const aeName of aeNames) this.sceneEntity.addAnimated(ResourceManager.getAnimatedData(aeName))
        this.worldMgr.ecs.addComponent(this.entity, new MovableStatsComponent(stats))
        this.worldMgr.ecs.addComponent(this.entity, new AnimatedSceneEntityComponent(this.sceneEntity))
        this.worldMgr.ecs.addComponent(this.entity, new LastWillComponent(() => this.beamUp()))
        const objectKey = this.entityType.toLowerCase()
        const objectName = GameConfig.instance.objectNames[objectKey] || ''
        const sfxKey = GameConfig.instance.objTtSFXs[objectKey] || ''
        if (objectName) this.worldMgr.ecs.addComponent(this.entity, new TooltipComponent(this.entity, objectName, sfxKey, () => {
            const health = this.worldMgr.ecs.getComponents(this.entity).getOptional(HealthComponent)?.health ?? 0
            return TooltipSpriteBuilder.getTooltipSprite(objectName, health)
        }))
        this.worldMgr.entityMgr.addEntity(this.entity, this.entityType)
        if (entityType === EntityType.SMALL_MLP) {
            const weaponCfg = GameConfig.instance.weaponTypes.smallLazer
            this.worldMgr.ecs.addComponent(this.entity, new LaserBeamTurretComponent(weaponCfg))
        } else if (entityType === EntityType.LARGE_MLP || entityType === EntityType.LARGE_DIGGER) {
            const weaponCfg = GameConfig.instance.weaponTypes.bigLazer
            this.worldMgr.ecs.addComponent(this.entity, new LaserBeamTurretComponent(weaponCfg))
        }
    }

    update(elapsedMs: number) {
        if (!this.job || this.selected || this.isInBeam() || this.carriedBy || this.portering) return
        if (this.job.jobState !== JOB_STATE.incomplete) {
            this.stopJob()
            return
        }
        const grabbedJobItem = this.grabJobItem(elapsedMs, this.job.carryItem)
        if (!grabbedJobItem) return
        const workplaceReached = this.moveToClosestTarget(this.job.getWorkplace(this), elapsedMs) === MOVE_STATE.targetReached
        if (!workplaceReached) return
        if (!this.job.isReadyToComplete()) {
            this.sceneEntity.setAnimation(ANIM_ENTITY_ACTIVITY.stand)
            return
        }
        const workActivity = this.job.getWorkActivity() || ANIM_ENTITY_ACTIVITY.stand
        if (!this.workAudioId && this.job.workSoundVehicle) {
            this.workAudioId = this.worldMgr.sceneMgr.addPositionalAudio(this.sceneEntity, this.job.workSoundVehicle, true)
        }
        if (workActivity === RAIDER_ACTIVITY.drill) {
            const workplace = this.job.getWorkplace(this)
            if (!this.job.surface || !workplace) {
                this.stopJob()
                return
            }
            this.sceneEntity.headTowards(this.job.surface.getCenterWorld2D())
            this.sceneEntity.setAnimation(workActivity)
            this.job.surface.addDrillTimeProgress(this.getDrillTimeSeconds(this.job.surface), elapsedMs, workplace.targetLocation)
        } else if (workActivity === ANIM_ENTITY_ACTIVITY.stand) {
            this.sceneEntity.setAnimation(workActivity)
            this.completeJob()
        } else {
            this.sceneEntity.setAnimation(workActivity, () => {
                this.completeJob()
            }, this.job.getExpectedTimeLeft())
        }
    }

    beamUp(dropCarried: boolean = false) {
        if (this.carriedVehicle) {
            const carried = this.carriedVehicle
            const sceneComponent = this.worldMgr.ecs.getComponents(carried.entity).get(AnimatedSceneEntityComponent)
            if (!sceneComponent.syncPosition) {
                const position = carried.sceneEntity.getWorldPosition(new Vector3())
                const rotation = carried.sceneEntity.getWorldQuaternion(carried.sceneEntity.quaternion.clone())
                for (const [index, item] of this.sceneEntity.carriedByIndex) {
                    if (item === carried.sceneEntity) this.sceneEntity.carriedByIndex.delete(index)
                }
                this.worldMgr.sceneMgr.addSceneEntity(carried.sceneEntity)
                carried.sceneEntity.position.copy(position)
                carried.sceneEntity.quaternion.copy(rotation)
                carried.setPosition(position)
                sceneComponent.syncPosition = true
            }
            carried.carriedBy = undefined
            carried.beamUp(dropCarried)
        }
        this.carriedVehicle = undefined
        if (dropCarried) {
            const surface = this.getSurface()
            const pathSurface = surface.neighbors.find((n) => n.building?.entityType === EntityType.DOCKS)?.building?.primaryPathSurface
            const spawnSurface = [surface, ...surface.neighbors].find((s) => s.isWalkable()) ?? pathSurface
            if (spawnSurface) {
                for (let c = 0; c < this.stats.costOre; c++) MaterialSpawner.spawnMaterial(this.worldMgr, EntityType.ORE, spawnSurface.getRandomPosition())
                for (let c = 0; c < this.stats.costCrystal; c++) MaterialSpawner.spawnMaterial(this.worldMgr, EntityType.CRYSTAL, spawnSurface.getRandomPosition())
            }
            this.dropDriver()
        }
        const components = this.worldMgr.ecs.getComponents(this.entity)
        EventBroker.publish(new WorldLocationEvent(EventKey.LOCATION_DEATH, components.get(PositionComponent)))
        components.getOptional(SelectionFrameComponent)?.deselect()
        this.worldMgr.ecs.removeComponent(this.entity, SelectionFrameComponent)
        this.worldMgr.ecs.removeComponent(this.entity, MapMarkerComponent)
        EventBroker.publish(new UpdateRadarEntityEvent(MAP_MARKER_TYPE.default, this.entity, MAP_MARKER_CHANGE.remove))
        this.worldMgr.ecs.removeComponent(this.entity, ScannerComponent)
        EventBroker.publish(new UpdateRadarEntityEvent(MAP_MARKER_TYPE.scanner, this.entity, MAP_MARKER_CHANGE.remove))
        this.worldMgr.ecs.addComponent(this.entity, new BeamUpComponent(this))
        if (this.driver) this.worldMgr.entityMgr.removeEntity(this.driver.entity)
        this.worldMgr.entityMgr.vehicles.remove(this)
        this.worldMgr.entityMgr.vehiclesInBeam.push(this)
    }

    disposeFromWorld() {
        this.worldMgr.sceneMgr.disposeSceneEntity(this.sceneEntity)
        if (this.workAudioId) EventBroker.publish(new SceneAudioRemoveEvent(this.workAudioId))
        this.workAudioId = undefined
        if (this.engineSoundId) EventBroker.publish(new SceneAudioRemoveEvent(this.engineSoundId))
        this.engineSoundId = undefined
        this.worldMgr.entityMgr.removeEntity(this.entity)
        this.worldMgr.ecs.removeEntity(this.entity)
    }

    /*
    Movement
     */

    findShortestPath(targets: PathTarget[] | PathTarget | undefined): TerrainPath | undefined {
        return this.worldMgr.sceneMgr.terrain.pathFinder.findShortestPath(this.getPosition2D(), targets, this.stats, 1)
    }

    private moveToClosestTarget(target: PathTarget | undefined, elapsedMs: number): MoveState {
        const result = this.moveToClosestTargetInternal(target, elapsedMs)
        if (result === MOVE_STATE.moved) {
            this.onEntityMoved()
        } else if (result === MOVE_STATE.targetUnreachable) {
            console.warn('Vehicle could not move to job target, stopping job', this.job?.constructor.name, this.job?.priorityIdentifier)
            this.stopJob()
        }
        return result
    }

    onEntityMoved() {
        const vehiclePosition2D = this.sceneEntity.position2D
        for (const rocky of this.worldMgr.entityMgr.rockMonsters) {
            const components = this.worldMgr.ecs.getComponents(rocky)
            const rockySceneEntity = components.get(AnimatedSceneEntityComponent).sceneEntity
            if (rockySceneEntity.currentAnimation === ROCK_MONSTER_ACTIVITY.unpowered) {
                const positionComponent = components.get(PositionComponent)
                const rockyPosition2D = positionComponent.getPosition2D()
                const wakeRadius = components.get(MonsterStatsComponent).stats.wakeRadius
                if (vehiclePosition2D.distanceToSquared(rockyPosition2D) < Math.pow(wakeRadius + this.stats.collRadius, 2)) {
                    rockySceneEntity.setAnimation(ROCK_MONSTER_ACTIVITY.wakeUp, () => {
                        this.worldMgr.ecs.addComponent(rocky, new RaiderScareComponent(RAIDER_SCARE_RANGE.rocky))
                        this.worldMgr.ecs.addComponent(rocky, new RockMonsterBehaviorComponent())
                        EventBroker.publish(new WorldLocationEvent(EventKey.LOCATION_MONSTER, positionComponent))
                    })
                }
            }
        }
    }

    private moveToClosestTargetInternal(target: PathTarget | undefined, elapsedMs: number): MoveState {
        if (!target) return MOVE_STATE.targetUnreachable
        let pathUpdated = false
        if (!this.currentPath || !target.targetLocation.equals(this.currentPath.target.targetLocation)) {
            const path = this.findShortestPath(target)
            this.currentPath = path && path.locations.length > 0 ? path : undefined
            if (!this.currentPath) return MOVE_STATE.targetUnreachable
            pathUpdated = true
        }
        const step = this.determineStep(elapsedMs, this.currentPath)
        if (step.targetReached) {
            if (target.building) this.sceneEntity.headTowards(target.building.primarySurface.getCenterWorld2D())
            return MOVE_STATE.targetReached
        }
        if (!pathUpdated) {
            const pathFinder = this.worldMgr.sceneMgr.terrain.pathFinder
            const currentSurface = this.worldMgr.sceneMgr.terrain.getSurfaceFromWorld(this.getPosition())
            const nextSurface = this.worldMgr.sceneMgr.terrain.getSurfaceFromWorld(step.position)
            if (PathFinder.getWeight(pathFinder.surfaces[currentSurface.x][currentSurface.y], this.stats) !== 0 &&
                PathFinder.getWeight(pathFinder.surfaces[nextSurface.x][nextSurface.y], this.stats) === 0) {
                // Recalculate path when running into obstacle
                this.currentPath = undefined
                return this.moveToClosestTarget(target, elapsedMs)
            }
        }
        this.setPosition(step.position)
        this.sceneEntity.headTowards(step.focusPoint)
        this.sceneEntity.setAnimation(this.getRouteActivity())
        this.sceneEntity.turnWheels(elapsedMs * this.getSpeed() / 1000 * 4 * Math.PI)
        return MOVE_STATE.moved
    }

    private determineStep(elapsedMs: number, currentPath: TerrainPath): EntityStep {
        const stepLength = this.getSpeed() * elapsedMs / NATIVE_UPDATE_INTERVAL // XXX use average speed between current and target position
        const maxTurn = 2 * Math.PI * stepLength / TILESIZE
        const pos = this.getPosition2D()
        const dir3d = new Vector3(0, 0, 1).applyQuaternion(this.sceneEntity.quaternion)
        const dir = new Vector2(dir3d.x, dir3d.z)
        const step = currentPath.step(pos, dir, stepLength, maxTurn)
        const targetWorld = this.worldMgr.sceneMgr.getFloorPosition(step.position)
        targetWorld.y += this.worldMgr.ecs.getComponents(this.entity).getOptional(PositionComponent)?.floorOffset ?? 0
        return new EntityStep(targetWorld, step.position.clone().add(step.direction), stepLength - step.remainingStepLength, step.targetReached)
    }

    getSpeed(): number {
        return this.stats.routeSpeed[this.level]
    }

    getRouteActivity(): AnimEntityActivity {
        return ANIM_ENTITY_ACTIVITY.route
    }

    getDefaultAnimationName(): AnimEntityActivity {
        return ANIM_ENTITY_ACTIVITY.stand
    }

    /*
    Selection
     */

    get selected(): boolean {
        const selectionFrameComponent = this.worldMgr.ecs.getComponents(this.entity).getOptional(SelectionFrameComponent)
        return !!selectionFrameComponent?.isSelected()
    }

    isInSelection(): boolean {
        return this.isSelectable() || this.selected
    }

    select(primary: boolean): boolean {
        if (!this.isSelectable()) return false
        const selectionFrameComponent = this.worldMgr.ecs.getComponents(this.entity).getOptional(SelectionFrameComponent)
        primary ? selectionFrameComponent?.select() : selectionFrameComponent?.selectSecondary()
        this.sceneEntity.setAnimation(ANIM_ENTITY_ACTIVITY.stand)
        if (this.workAudioId) EventBroker.publish(new SceneAudioRemoveEvent(this.workAudioId))
        this.workAudioId = undefined
        return true
    }

    deselect() {
        this.worldMgr.ecs.getComponents(this.entity).getOptional(SelectionFrameComponent)?.deselect()
    }

    isSelectable(): boolean {
        return !this.selected && !this.isInBeam() && !this.upgrading && !this.portering && !this.carriedBy
    }

    isInBeam(): boolean {
        return !this.worldMgr.ecs.getComponents(this.entity).has(SelectionFrameComponent)
    }

    /*
    Working on Jobs
     */

    stopJob() {
        if (this.workAudioId) EventBroker.publish(new SceneAudioRemoveEvent(this.workAudioId))
        this.workAudioId = undefined
        this.dropCarried(false)
        if (!this.job) return
        this.job.unAssign(this)
        if (this.followUpJob) this.followUpJob.unAssign(this)
        this.job = undefined
        this.followUpJob = undefined
        this.sceneEntity.setAnimation(ANIM_ENTITY_ACTIVITY.stand)
    }

    private completeJob() {
        if (this.workAudioId) EventBroker.publish(new SceneAudioRemoveEvent(this.workAudioId))
        this.workAudioId = undefined
        this.job?.onJobComplete(this)
        this.sceneEntity.setAnimation(ANIM_ENTITY_ACTIVITY.stand)
        if (this.job?.jobState === JOB_STATE.incomplete) return
        if (this.job) this.job.unAssign(this)
        this.job = this.followUpJob
        this.followUpJob = undefined
        if (this.job && !GameState.priorityList.isEnabled(this.job.priorityIdentifier)) {
            this.job.unAssign(this)
            this.job = undefined
        }
    }

    getDrillTimeSeconds(surface: Surface | undefined): number {
        if (!surface) return 0
        const statsDrillName = surface.surfaceType.statsDrillName
        if (!statsDrillName) return 0
        return this.stats[statsDrillName]?.[this.level] || 0
    }

    setJob(job: Job, followUpJob?: Job) {
        if (!this.driver || this.portering || this.carriedBy) return
        if (this.job !== job) this.stopJob()
        this.job = job
        if (this.job) this.job.assign(this)
        this.followUpJob = followUpJob
        if (this.followUpJob) this.followUpJob.assign(this)
    }

    private grabJobItem(elapsedMs: number, carryItem: MaterialEntity | undefined): boolean {
        if (!carryItem) {
            return true // nothing to do here
        } else if (!this.carriedItems.has(carryItem)) {
            const positionAsPathTarget = PathTarget.fromLocation(carryItem.getPosition2D(), ITEM_ACTION_RANGE_SQ)
            if (this.moveToClosestTarget(positionAsPathTarget, elapsedMs) === MOVE_STATE.targetReached) {
                this.sceneEntity.setAnimation(ANIM_ENTITY_ACTIVITY.stand)
                if (this.loadItemDelayMs > 0) {
                    this.loadItemDelayMs -= elapsedMs
                } else {
                    this.carriedItems.add(carryItem)
                    this.sceneEntity.pickupEntity(carryItem.sceneEntity)
                    return true
                }
            } else {
                this.loadItemDelayMs = 500
            }
            return false
        } else if (this.hasCapacity()) {
            const fulfillerPos = this.getPosition2D()
            const matNearby = this.worldMgr.entityMgr.materials.find((m) => { // XXX Move to entity manager and optimize with quad tree
                if (m.entityType !== this.job?.carryItem?.entityType || m.carryJob?.hasFulfiller() || m.carryJob?.jobState !== JOB_STATE.incomplete) return false
                const pos = this.worldMgr.ecs.getComponents(m.entity).getOptional(PositionComponent)
                if (!pos) return false
                return pos.getPosition2D().distanceToSquared(fulfillerPos) < Math.pow(3 * TILESIZE, 2) // XXX Improve range, since this is executed on each frame
            })
            if (matNearby?.carryJob) {
                const workplace = this.job?.getWorkplace(this)
                if (workplace?.building) {
                    this.job = matNearby.carryJob
                    this.job.assign(this)
                } else if (workplace?.site) {
                    if (!workplace.site.needs(carryItem.entityType)) {
                        return true
                    }
                    this.job = matNearby.carryJob
                    this.job.assign(this)
                }
            }
            return true
        }
        return true
    }

    dropCarried(unAssignFromSite: boolean): MaterialEntity[] {
        if (this.carriedItems.size < 1) return []
        if (unAssignFromSite) for (const i of this.carriedItems) i.carryJob?.target?.site?.unAssign(i)
        this.sceneEntity.removeAllCarried()
        const carriedEntities: MaterialEntity[] = []
        for (const carried of this.carriedItems) {
            const floorPosition = carried.worldMgr.sceneMgr.terrain.getFloorPosition(carried.getPosition2D())
            carried.setPosition(floorPosition)
            carried.worldMgr.sceneMgr.addSceneEntity(carried.sceneEntity)
            carriedEntities.push(carried)
        }
        this.carriedItems.clear()
        return carriedEntities
    }

    addDriver(driver: Raider) {
        if (this.driver !== driver) this.dropDriver()
        this.driver = driver
        this.driver.vehicle = this
        if (this.stats.invisibleDriver) {
            this.driver.sceneEntity.visible = false
        } else {
            const positionComponent = this.worldMgr.ecs.getComponents(this.driver.entity).get(PositionComponent)
            positionComponent.position.set(0, 0, 0)
            positionComponent.markDirty()
            this.sceneEntity.addDriver(this.driver.sceneEntity)
            this.sceneEntity.restartAnimation()
        }
        this.worldMgr.ecs.removeComponent(this.driver.entity, MapMarkerComponent)
        EventBroker.publish(new UpdateRadarEntityEvent(MAP_MARKER_TYPE.default, this.driver.entity, MAP_MARKER_CHANGE.remove))
        const driverScannerComponent = this.worldMgr.ecs.getComponents(this.driver.entity).getOptional(ScannerComponent)
        if (driverScannerComponent) this.worldMgr.ecs.addComponent(this.entity, driverScannerComponent)
        if (this.stats.engineSound && !this.engineSoundId && !SaveGameManager.preferences.muteDevSounds) this.engineSoundId = this.worldMgr.sceneMgr.addPositionalAudio(this.sceneEntity, this.stats.engineSound, true)
        if (this.selected) EventBroker.publish(new SelectionChanged(this.worldMgr.entityMgr))
    }

    dropDriver() {
        const surface = this.getSurface()
        const walkableSurface = [surface, ...surface.neighbors].find((s) => s.isWalkable() || s.building?.entityType === EntityType.DOCKS)
        if (!walkableSurface) return
        this.stopJob()
        if (!this.driver) return
        this.sceneEntity.removeDriver()
        this.driver.vehicle = undefined
        const hopOffSpot = walkableSurface.building?.entityType === EntityType.DOCKS ? walkableSurface.building.primaryPathSurface!.getRandomPosition() : walkableSurface.getRandomPosition()
        const floorPosition = this.driver.worldMgr.sceneMgr.getFloorPosition(hopOffSpot)
        this.driver.setPosition(floorPosition)
        this.driver.sceneEntity.rotation.y = this.sceneEntity.heading
        this.driver.worldMgr.sceneMgr.addSceneEntity(this.driver.sceneEntity)
        this.driver.sceneEntity.setAnimation(ANIM_ENTITY_ACTIVITY.stand)
        this.worldMgr.ecs.addComponent(this.driver.entity, new MapMarkerComponent(MAP_MARKER_TYPE.default))
        EventBroker.publish(new UpdateRadarEntityEvent(MAP_MARKER_TYPE.default, this.driver.entity, MAP_MARKER_CHANGE.update, floorPosition))
        this.driver.sceneEntity.visible = true
        const scannerComponent = this.worldMgr.ecs.getComponents(this.entity).getOptional(ScannerComponent)
        if (scannerComponent) this.worldMgr.ecs.getComponents(this.driver.entity).add(scannerComponent)
        const scannerRange = this.stats.surveyRadius?.[this.level] ?? 0
        if (!scannerRange) {
            this.worldMgr.ecs.removeComponent(this.entity, ScannerComponent)
            EventBroker.publish(new UpdateRadarEntityEvent(MAP_MARKER_TYPE.scanner, this.entity, MAP_MARKER_CHANGE.update, this.worldMgr.ecs.getComponents(this.entity).get(PositionComponent).position))
        }
        this.driver = undefined
        if (this.engineSoundId) EventBroker.publish(new SceneAudioRemoveEvent(this.engineSoundId))
        this.engineSoundId = undefined
        if (this.selected) EventBroker.publish(new SelectionChanged(this.worldMgr.entityMgr))
    }

    getRequiredTraining(): RaiderTraining {
        if (this.stats.crossLand && !this.stats.crossLava && !this.stats.crossWater) {
            return RAIDER_TRAINING.driver
        } else if (!this.stats.crossLand && !this.stats.crossLava && this.stats.crossWater) {
            return RAIDER_TRAINING.sailor
        }
        return RAIDER_TRAINING.pilot
    }

    isPrepared(job: Job): boolean {
        const carryType = job.carryItem?.entityType
        return (job.requiredTool === RAIDER_TOOL.drill && this.canDrill(job.surface))
            || (job.priorityIdentifier === PRIORITY_IDENTIFIER.clearing && this.canClear())
            || ((carryType === EntityType.ORE || carryType === EntityType.CRYSTAL || carryType === EntityType.ELECTRIC_FENCE) && this.hasCapacity())
    }

    doubleSelect(): boolean {
        if (!this.selected || !this.stats.canDoubleSelect || !this.driver) return false
        this.worldMgr.ecs.getComponents(this.entity).getOptional(SelectionFrameComponent)?.doubleSelect()
        return true
    }

    canDrill(surface: Surface | undefined): boolean {
        return !!surface && this.getDrillTimeSeconds(surface) > 0
    }

    canClear(): boolean {
        return this.stats.canClearRubble
    }

    hasCapacity(): boolean {
        return this.carriedItems.size < this.getCarryCapacity()
    }

    isReadyToTakeAJob(): boolean {
        return !this.job && !this.selected && !this.isInBeam() && !this.carriedBy && !this.portering && !!this.driver
    }

    getCarryCapacity(): number {
        return this.stats.maxCarry?.[this.level] || 0
    }

    unblockBuildingPowerPath() {
        const surface = this.getSurface()
        if (surface.building) {
            const walkableNeighbor = surface.neighbors.find((n) => !n.site && n.isWalkable() && !n.building)
            if (walkableNeighbor) this.setJob(new MoveJob(walkableNeighbor.getCenterWorld2D()))
        }
    }

    getDriverActivity() {
        return this.sceneEntity.currentAnimation === ANIM_ENTITY_ACTIVITY.stand ? this.driverActivityStand : this.driverActivityRoute
    }

    canUpgrade(upgrade: VehicleUpgrade): boolean {
        if (this.upgrades.has(upgrade)) return false
        const costIndex = VehicleUpgrades.toCostIndex(upgrade)
        const upgradeCostOre = this.stats.upgradeCostOre?.[costIndex] ?? 0
        const upgradeCostBrick = this.stats.upgradeCostStuds?.[costIndex] ?? 0
        if (GameState.numBrick < upgradeCostBrick && GameState.numOre < upgradeCostOre) return false
        const upgraded = new Set([...this.upgrades, upgrade])
        const nextUpgradeLevel = VehicleUpgrades.toUpgradeString(upgraded)
        return this.sceneEntity.animationData.some((animEntityData) => animEntityData.upgradesByLevel.get(nextUpgradeLevel))
    }

    addUpgrade(upgrade: VehicleUpgrade) {
        this.upgrades.add(upgrade)
        const upgradeLevel = VehicleUpgrades.toUpgradeString(this.upgrades)
        this.sceneEntity.setUpgradeLevel(upgradeLevel)
        this.level = parseInt(upgradeLevel, 2) // Number() does not support radix
        const components = this.worldMgr.ecs.getComponents(this.entity)
        components.get(HealthComponent).rockFallDamage = GameConfig.instance.getRockFallDamage(this.entityType, this.level)
        const scannerRange = this.stats.surveyRadius?.[this.level] ?? 0
        if (scannerRange) this.worldMgr.ecs.addComponent(this.entity, new ScannerComponent(scannerRange))
    }

    getRepairValue(): number {
        return 0
    }

    getPosition(): Vector3 {
        return this.worldMgr.ecs.getComponents(this.entity).get(PositionComponent).position.clone()
    }

    getPosition2D(): Vector2 {
        return this.worldMgr.ecs.getComponents(this.entity).get(PositionComponent).getPosition2D()
    }

    setPosition(position: Vector3) {
        const surface = this.worldMgr.sceneMgr.terrain.getSurfaceFromWorld(position)
        const positionComponent = this.worldMgr.ecs.getComponents(this.entity).getOptional(PositionComponent)
        if (positionComponent) {
            positionComponent.position.copy(position)
            positionComponent.surface = surface
            positionComponent.markDirty()
        }
        for (const carriedItem of this.carriedItems) {
            const carriedPositionComponent = this.worldMgr.ecs.getComponents(carriedItem.entity).getOptional(PositionComponent)
            if (carriedPositionComponent) {
                carriedItem.sceneEntity.getWorldPosition(carriedPositionComponent.position)
                carriedPositionComponent.surface = this.worldMgr.sceneMgr.terrain.getSurfaceFromWorld(carriedPositionComponent.position)
                carriedPositionComponent.markDirty()
            }
        }
        if (this.carriedVehicle && !this.worldMgr.ecs.getComponents(this.carriedVehicle.entity).get(AnimatedSceneEntityComponent).syncPosition) {
            this.carriedVehicle.setPosition(position)
        }
    }

    getSurface(): Surface {
        return this.worldMgr.ecs.getComponents(this.entity).get(PositionComponent).surface
    }

    private getNearbySurfaces(): Surface[] {
        const surface = this.getSurface()
        return [surface, ...surface.neighbors]
    }

    canLoad(): boolean {
        const surfsToCheck = this.getNearbySurfaces()
        const canPickupVehicle = this.stats.carryVehicles && !this.carriedVehicle && !this.portering && this.worldMgr.entityMgr.vehicles.some((v) => v.stats.vehicleCanBeCarried && !v.carriedBy && !v.portering && surfsToCheck.includes(v.getSurface()))
        const vehicleSurface = this.getSurface()
        const canPickupMaterial = this.worldMgr.entityMgr.materials.some((m) => m.getSurface() === vehicleSurface)
        return canPickupVehicle || canPickupMaterial
    }

    pickupNearbyEntity(): void {
        if (this.portering) return
        const surfsToCheck = this.getNearbySurfaces()
        if (this.stats.carryVehicles && !this.carriedVehicle) {
            this.carriedVehicle = PRNG.movement.sample(this.worldMgr.entityMgr.vehicles.filter((v) => v.stats.vehicleCanBeCarried && !v.carriedBy && !v.portering && surfsToCheck.includes(v.getSurface())))
            if (this.carriedVehicle) {
                this.loadCarriedVehicle()
                return
            }
        }
        // TODO Find closest material to pick up
        console.warn('Picking up nearby material not yet implemented')
    }

    private loadCarriedVehicle() {
        if (!this.carriedVehicle) return
        this.portering = true
        this.carriedVehicle.carriedBy = this.entity
        if (this.carriedVehicle.selected) EventBroker.publish(new DeselectAll()) // XXX Only remove carried vehicle from selection
        if (this.selected) EventBroker.publish(new SelectionChanged(this.worldMgr.entityMgr))
        this.sceneEntity.headTowards(this.carriedVehicle.getPosition2D())
        this.sceneEntity.setAnimation('Activity_Opening', () => {
            if (!this.carriedVehicle) return // happens for beamup during load/unload
            const carried = this.carriedVehicle
            this.worldMgr.ecs.getComponents(carried.entity).get(AnimatedSceneEntityComponent).syncPosition = false
            this.sceneEntity.add(carried.sceneEntity)
            carried.sceneEntity.position.set(0, 0, 0)
            carried.sceneEntity.rotation.set(0, 0, 0)
            carried.setPosition(this.getPosition())
            this.carriedVehicle.sceneEntity.setAnimation('Activity_FloatOn', () => {
                if (!this.carriedVehicle) return // happens for beamup during load/unload
                this.carriedVehicle.sceneEntity.rotation.set(0, 0, 0)
                this.carriedVehicle.sceneEntity.setAnimation(ANIM_ENTITY_ACTIVITY.stand)
                this.sceneEntity.pickupEntity(this.carriedVehicle.sceneEntity)
                this.sceneEntity.setAnimation('Activity_Closing', () => {
                    this.sceneEntity.setAnimation(ANIM_ENTITY_ACTIVITY.stand)
                    this.portering = false
                    if (this.selected) EventBroker.publish(new SelectionChanged(this.worldMgr.entityMgr))
                })
            })
        })
    }

    unloadVehicle() {
        if (this.portering) return
        const accessibleNeighbors = this.getSurface().neighbors.filter((n) => n.isWalkable()) // XXX Use accessible surface for the carried type
        const direction = this.sceneEntity.getWorldDirection(new Vector3())
        const targetedPosition = this.getSurface().getCenterWorld2D().add(new Vector2(direction.x, direction.z).setLength(TILESIZE))
        const targetedSurface = this.getSurface().terrain.getSurfaceFromWorld2D(targetedPosition)
        const unloadSurface = accessibleNeighbors.includes(targetedSurface) ? targetedSurface : PRNG.movement.sample(accessibleNeighbors)
        if (!this.carriedVehicle || !unloadSurface) return
        this.portering = true
        const dropOffVehicle = this.carriedVehicle
        if (this.selected) EventBroker.publish(new SelectionChanged(this.worldMgr.entityMgr))
        this.sceneEntity.headTowards(unloadSurface.getCenterWorld2D())
        this.sceneEntity.setAnimation('Activity_Opening', () => {
            if (this.carriedVehicle !== dropOffVehicle) return
            this.sceneEntity.removeAllCarried()
            this.sceneEntity.add(dropOffVehicle.sceneEntity)
            dropOffVehicle.sceneEntity.position.set(0, 0, 0)
            dropOffVehicle.sceneEntity.rotation.set(0, 0, 0)
            dropOffVehicle.sceneEntity.setAnimation('Activity_FloatOff', () => {
                if (this.carriedVehicle !== dropOffVehicle) return
                const unloadPosition = unloadSurface.getCenterWorld()
                const heading = this.sceneEntity.rotation.y + Math.PI
                this.worldMgr.sceneMgr.addSceneEntity(dropOffVehicle.sceneEntity)
                dropOffVehicle.sceneEntity.position.copy(unloadPosition)
                dropOffVehicle.sceneEntity.rotation.set(0, heading, 0)
                dropOffVehicle.setPosition(unloadPosition)
                dropOffVehicle.sceneEntity.setAnimation(ANIM_ENTITY_ACTIVITY.stand)
                dropOffVehicle.carriedBy = undefined
                this.worldMgr.ecs.getComponents(dropOffVehicle.entity).get(AnimatedSceneEntityComponent).syncPosition = true
                this.carriedVehicle = undefined
                this.sceneEntity.setAnimation('Activity_Closing', () => {
                    this.sceneEntity.setAnimation(ANIM_ENTITY_ACTIVITY.stand)
                    this.portering = false
                    if (this.selected) EventBroker.publish(new SelectionChanged(this.worldMgr.entityMgr))
                })
            })
        })
    }
}
