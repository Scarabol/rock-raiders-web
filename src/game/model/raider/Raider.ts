import { Vector2, Vector3 } from 'three'
import { RaidersAmountChangedEvent, SelectionChanged, UpdateRadarEntityEvent } from '../../../event/LocalEvents'
import { ITEM_ACTION_RANGE_SQ, NATIVE_UPDATE_INTERVAL, RAIDER_CARRY_SLOWDOWN, RAIDER_PATH_PRECISION, SPIDER_SLIP_RANGE_SQ, TILESIZE } from '../../../params'
import { ResourceManager } from '../../../resource/ResourceManager'
import { WorldManager } from '../../WorldManager'
import { ANIM_ENTITY_ACTIVITY, AnimationActivity, RAIDER_ACTIVITY, ROCK_MONSTER_ACTIVITY } from '../anim/AnimationActivity'
import { EntityStep } from '../EntityStep'
import { GameState } from '../GameState'
import { Job, JobFulfiller } from '../job/Job'
import { JOB_STATE } from '../job/JobState'
import { Surface } from '../../terrain/Surface'
import { TerrainPath } from '../../terrain/TerrainPath'
import { MaterialEntity } from '../material/MaterialEntity'
import { MOVE_STATE, MoveState } from '../MoveState'
import { PathTarget } from '../PathTarget'
import { Updatable } from '../Updateable'
import { VehicleEntity } from '../vehicle/VehicleEntity'
import { RAIDER_TOOL, RaiderTool } from './RaiderTool'
import { RAIDER_TRAINING, RaiderTraining } from './RaiderTraining'
import { EntityType } from '../EntityType'
import { GameEntity } from '../../ECS'
import { PositionComponent } from '../../component/PositionComponent'
import { BeamUpComponent } from '../../component/BeamUpComponent'
import { AnimatedSceneEntityComponent } from '../../component/AnimatedSceneEntityComponent'
import { SelectionFrameComponent } from '../../component/SelectionFrameComponent'
import { AnimatedSceneEntity } from '../../../scene/AnimatedSceneEntity'
import { SceneAudioRemoveEvent, WorldLocationEvent } from '../../../event/WorldEvents'
import { RaiderInfoComponent } from '../../component/RaiderInfoComponent'
import { RockMonsterBehaviorComponent } from '../../component/RockMonsterBehaviorComponent'
import { LastWillComponent } from '../../component/LastWillComponent'
import { MonsterStatsComponent } from '../../component/MonsterStatsComponent'
import { RAIDER_SCARE_RANGE, RaiderScareComponent } from '../../component/RaiderScareComponent'
import { EventKey } from '../../../event/EventKeyEnum'
import { ScannerComponent } from '../../component/ScannerComponent'
import { MAP_MARKER_CHANGE, MAP_MARKER_TYPE, MapMarkerComponent } from '../../component/MapMarkerComponent'
import { BulletComponent } from '../../component/BulletComponent'
import { GameConfig } from '../../../cfg/GameConfig'
import { EventBroker } from '../../../event/EventBroker'
import { TooltipComponent } from '../../component/TooltipComponent'
import { TooltipSpriteBuilder } from '../../../resource/TooltipSpriteBuilder'
import { SelectionNameComponent } from '../../component/SelectionNameComponent'
import { PRNG } from '../../factory/PRNG'
import { SaveGameRaider } from '../../../resource/SaveGameManager'
import { PathFinder } from '../../terrain/PathFinder'

export class Raider implements Updatable, JobFulfiller {
    readonly entityType: EntityType = EntityType.PILOT
    readonly entity: GameEntity
    readonly tools: RaiderTool[] = []
    readonly trainings: RaiderTraining[] = []
    readonly teamMember: SaveGameRaider
    worldMgr: WorldManager
    currentPath: TerrainPath | undefined
    level: number = 0
    job: Job | undefined
    followUpJob: Job | undefined
    workAudioId: number | undefined
    sceneEntity: AnimatedSceneEntity
    carries: MaterialEntity | undefined
    slipped: boolean = false
    thrown: boolean = false
    foodLevel: number = 1
    vehicle: VehicleEntity | undefined
    scared: boolean = false
    toolsIndex: number = 0
    weaponCooldown: number = 0
    resting: boolean = false
    idleCounter: number = PRNG.animation.randInt(3000)

    constructor(worldMgr: WorldManager, isTeamMember: boolean) {
        this.worldMgr = worldMgr
        this.addTool(RAIDER_TOOL.drill)
        this.entity = this.worldMgr.ecs.addEntity()
        this.sceneEntity = new AnimatedSceneEntity()
        this.sceneEntity.addAnimated(ResourceManager.getAnimatedData('mini-figures/pilot'))
        this.worldMgr.ecs.addComponent(this.entity, new AnimatedSceneEntityComponent(this.sceneEntity))
        this.worldMgr.ecs.addComponent(this.entity, new LastWillComponent(() => this.beamUp()))
        const objectKey = this.entityType.toLowerCase()
        this.teamMember = this.worldMgr.entityMgr.addRaiderToTeam(this, isTeamMember)
        const raiderName = this.teamMember.name || GameConfig.instance.objectNames[objectKey] || 'Rock Raider'
        const sfxKey = GameConfig.instance.objTtSFXs[objectKey] || ''
        this.worldMgr.ecs.addComponent(this.entity, new TooltipComponent(this.entity, raiderName, sfxKey, () => {
            return TooltipSpriteBuilder.getRaiderTooltipSprite(raiderName, this.maxTools(), this.tools, this.trainings)
        }))
        this.worldMgr.ecs.addComponent(this.entity, new SelectionNameComponent(this.sceneEntity)).setName(this.teamMember.name)
        this.worldMgr.entityMgr.addEntity(this.entity, this.entityType)
    }

    get stats() {
        return GameConfig.instance.stats.pilot
    }

    update(elapsedMs: number) {
        if (this.weaponCooldown > 0) this.weaponCooldown -= elapsedMs
        if (this.vehicle) {
            this.sceneEntity.setAnimation(this.vehicle.getDriverActivity())
            return
        }
        if (this.slipped || this.isInBeam() || this.thrown || this.selected || this.resting) return
        if (GameState.alarmMode && this.hasWeapon() && !this.job?.doOnAlarm) {
            this.fight(elapsedMs)
            return
        }
        if (!this.job) {
            this.scared = false
            this.worldMgr.ecs.getComponents(this.entity).get(RaiderInfoComponent).setBubbleTexture('bubbleIdle')
            if (this.idleCounter > 3000) {
                const idleAnim = PRNG.animation.sample(['Activity_Waiting1', 'Activity_Waiting2', 'Activity_Waiting3', 'Activity_Waiting4'])
                this.idleCounter = 0
                this.sceneEntity.setAnimation(idleAnim, () => {
                    this.sceneEntity.setAnimation(ANIM_ENTITY_ACTIVITY.stand)
                })
            } else {
                this.idleCounter += PRNG.animation.randInt(elapsedMs)
            }
            return
        }
        this.idleCounter = 0
        this.work(elapsedMs)
    }

    isDriving(): boolean {
        return !!this.vehicle
    }

    beamUp() {
        this.stopJob()
        const components = this.worldMgr.ecs.getComponents(this.entity)
        EventBroker.publish(new WorldLocationEvent(EventKey.LOCATION_DEATH, components.get(PositionComponent)))
        components.getOptional(SelectionFrameComponent)?.deselect()
        components.getOptional(SelectionNameComponent)?.setVisible(false)
        this.worldMgr.ecs.removeComponent(this.entity, SelectionFrameComponent)
        this.worldMgr.ecs.removeComponent(this.entity, MapMarkerComponent)
        EventBroker.publish(new UpdateRadarEntityEvent(MAP_MARKER_TYPE.default, this.entity, MAP_MARKER_CHANGE.remove))
        this.worldMgr.ecs.removeComponent(this.entity, ScannerComponent)
        EventBroker.publish(new UpdateRadarEntityEvent(MAP_MARKER_TYPE.scanner, this.entity, MAP_MARKER_CHANGE.remove))
        this.worldMgr.ecs.addComponent(this.entity, new BeamUpComponent(this))
        this.worldMgr.entityMgr.raiders.remove(this)
        this.worldMgr.entityMgr.raidersInBeam.push(this)
        EventBroker.publish(new RaidersAmountChangedEvent(this.worldMgr.entityMgr))
    }

    disposeFromWorld() {
        this.worldMgr.sceneMgr.disposeSceneEntity(this.sceneEntity)
        if (this.workAudioId) EventBroker.publish(new SceneAudioRemoveEvent(this.workAudioId))
        this.workAudioId = undefined
        this.worldMgr.entityMgr.removeEntity(this.entity)
        this.worldMgr.ecs.removeEntity(this.entity)
    }

    /*
    Movement
     */

    findShortestPath(targets: PathTarget[] | PathTarget | undefined): TerrainPath | undefined {
        return this.worldMgr.sceneMgr.terrain.pathFinder.findShortestPath(this.getPosition2D(), targets, this.stats, RAIDER_PATH_PRECISION, this.currentPath?.target.targetLocation)
    }

    private moveToClosestTarget(target: PathTarget | undefined, elapsedMs: number): MoveState {
        const result = this.moveToClosestTargetInternal(target, elapsedMs)
        if (result === MOVE_STATE.moved) {
            this.onEntityMoved()
        } else if (result === MOVE_STATE.targetUnreachable) {
            console.warn('Raider could not move to job target, stopping job', this.job?.constructor.name, this.job?.priorityIdentifier)
            this.stopJob()
        }
        return result
    }

    onEntityMoved() {
        const raiderPosition2D = this.getPosition2D()
        this.worldMgr.entityMgr.spiders.some((spider) => {
            const components = this.worldMgr.ecs.getComponents(spider)
            const spiderPosition2D = components.get(PositionComponent).getPosition2D()
            if (raiderPosition2D.distanceToSquared(spiderPosition2D) < SPIDER_SLIP_RANGE_SQ) {
                this.slip()
                this.worldMgr.entityMgr.removeEntity(spider)
                this.worldMgr.ecs.removeEntity(spider)
                const sceneEntityComponent = components.getOptional(AnimatedSceneEntityComponent)
                if (sceneEntityComponent) this.worldMgr.sceneMgr.disposeSceneEntity(sceneEntityComponent.sceneEntity)
                return true
            }
            return false
        })
        for (const rocky of this.worldMgr.entityMgr.rockMonsters) {
            const components = this.worldMgr.ecs.getComponents(rocky)
            const rockySceneEntity = components.get(AnimatedSceneEntityComponent).sceneEntity
            if (rockySceneEntity.currentAnimation === ROCK_MONSTER_ACTIVITY.unpowered) {
                const positionComponent = components.get(PositionComponent)
                const rockyPosition2D = positionComponent.getPosition2D()
                const wakeRadius = components.get(MonsterStatsComponent).stats.wakeRadius
                if (raiderPosition2D.distanceToSquared(rockyPosition2D) < Math.pow(wakeRadius + this.stats.collRadius, 2)) {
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
            const currentPath = this.currentPath
            for (const [index, l] of currentPath.locations.entries()) {
                if (index < currentPath.locations.length - 1) l.add(new Vector2().random().subScalar(0.5).multiplyScalar(TILESIZE / RAIDER_PATH_PRECISION))
            } // XXX Externalize precision
            pathUpdated = true
        }
        const step = this.determineStep(elapsedMs, this.currentPath)
        if (step.targetReached) {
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
        if (this.foodLevel > 0) this.foodLevel -= step.stepLength * step.stepLength / TILESIZE / TILESIZE / 5
        if (!!this.carries) {
            // XXX Adjust balancing for resting
            const chanceToRestPerSecond = this.stats.restPercent / 20 * Math.max(0, 1 - this.foodLevel / this.stats.restPercent)
            if (PRNG.movement.random() < chanceToRestPerSecond * elapsedMs / 1000) {
                this.resting = true
                this.sceneEntity.setAnimation('Activity_Rest', () => {
                    this.resting = false
                })
            }
        }
        this.worldMgr.ecs.getComponents(this.entity).get(RaiderInfoComponent).setHungerIndicator(this.foodLevel)
        return MOVE_STATE.moved
    }

    private determineStep(elapsedMs: number, currentPath: TerrainPath): EntityStep {
        const stepLength = this.getSpeed() * elapsedMs / NATIVE_UPDATE_INTERVAL // XXX use average speed between current and target position
        const maxTurn = 2 * Math.PI * stepLength / TILESIZE * RAIDER_PATH_PRECISION
        const pos = this.getPosition2D()
        const dir3d = new Vector3(0, 0, 1).applyQuaternion(this.sceneEntity.quaternion)
        const dir = new Vector2(dir3d.x, dir3d.z)
        const step = currentPath.step(pos, dir, stepLength, maxTurn)
        const targetWorld = this.worldMgr.sceneMgr.getFloorPosition(step.position)
        targetWorld.y += this.worldMgr.ecs.getComponents(this.entity).getOptional(PositionComponent)?.floorOffset ?? 0
        return new EntityStep(targetWorld, step.position.clone().add(step.direction), stepLength - step.remainingStepLength, step.targetReached)
    }

    getSpeed(): number {
        const currentSurface = this.getSurface()
        const pathMultiplier = currentSurface.surfaceType.isPath ? this.stats.pathCoef : 1
        const rubbleMultiplier = currentSurface.surfaceType.hasRubble ? this.stats.rubbleCoef : 1
        const carriesMultiplier = !!this.carries ? RAIDER_CARRY_SLOWDOWN : 1
        return this.stats.routeSpeed[this.level] * pathMultiplier * rubbleMultiplier * carriesMultiplier
    }

    getRouteActivity(): AnimationActivity {
        if (this.scared) {
            return RAIDER_ACTIVITY.runPanic
        } else if (this.getSurface().surfaceType.hasRubble) {
            return !!this.carries ? RAIDER_ACTIVITY.carryRubble : RAIDER_ACTIVITY.routeRubble
        } else {
            return !!this.carries ? ANIM_ENTITY_ACTIVITY.carry : ANIM_ENTITY_ACTIVITY.route
        }
    }

    private slip() {
        if (this.selected) {
            this.deselect()
            this.worldMgr.entityMgr.selection.raiders.remove(this)
            EventBroker.publish(new SelectionChanged(this.worldMgr.entityMgr))
        }
        this.dropCarried(true)
        if (PRNG.movement.randInt(100) < 10) this.stopJob()
        this.slipped = true
        this.sceneEntity.setAnimation(RAIDER_ACTIVITY.slip, () => {
            this.slipped = false
        })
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
        const components = this.worldMgr.ecs.getComponents(this.entity)
        const selectionFrameComponent = components.getOptional(SelectionFrameComponent)
        primary ? selectionFrameComponent?.select() : selectionFrameComponent?.selectSecondary()
        components.getOptional(SelectionNameComponent)?.setVisible(true)
        this.sceneEntity.setAnimation(this.getDefaultAnimationName())
        if (this.workAudioId) EventBroker.publish(new SceneAudioRemoveEvent(this.workAudioId))
        this.workAudioId = undefined
        return true
    }

    getDefaultAnimationName(): AnimationActivity {
        return this.carries ? ANIM_ENTITY_ACTIVITY.standCarry : ANIM_ENTITY_ACTIVITY.stand
    }

    deselect() {
        const components = this.worldMgr.ecs.getComponents(this.entity)
        components.getOptional(SelectionFrameComponent)?.deselect()
        components.getOptional(SelectionNameComponent)?.setVisible(false)
    }

    isSelectable(): boolean {
        return !this.selected && !this.isInBeam() && !this.slipped && !this.vehicle && !this.scared && !this.thrown && !this.resting
    }

    private isInBeam(): boolean {
        return !this.worldMgr.ecs.getComponents(this.entity).has(SelectionFrameComponent)
    }

    /*
    Working on Jobs
     */

    setJob(job: Job, followUpJob?: Job) {
        if (this.job !== job) this.stopJob()
        this.job = job
        this.worldMgr.ecs.getComponents(this.entity).get(RaiderInfoComponent).setBubbleTexture(this.job.getJobBubble())
        if (this.job) this.job.assign(this)
        this.followUpJob = followUpJob
        if (this.followUpJob) this.followUpJob.assign(this)
    }

    getDrillTimeSeconds(surface: Surface): number {
        if (!surface || !this.hasTool(RAIDER_TOOL.drill)) return 0
        const statsDrillName = surface.surfaceType.statsDrillName
        if (!statsDrillName) return 0
        return this.stats[statsDrillName]?.[this.level] || 0
    }

    stopJob() {
        this.dropCarried(false)
        if (this.workAudioId) EventBroker.publish(new SceneAudioRemoveEvent(this.workAudioId))
        this.workAudioId = undefined
        if (!this.job) return
        this.job.unAssign(this)
        if (this.followUpJob) this.followUpJob.unAssign(this)
        this.job = undefined
        this.followUpJob = undefined
        this.sceneEntity.setAnimation(this.getDefaultAnimationName())
        this.worldMgr.ecs.getComponents(this.entity).get(RaiderInfoComponent).setBubbleTexture('bubbleIdle')
    }

    dropCarried(unAssignFromSite: boolean): MaterialEntity[] {
        if (!this.carries) return []
        if (unAssignFromSite) this.carries.carryJob?.target?.site?.unAssign(this.carries)
        this.sceneEntity.removeAllCarried()
        const dropTarget = this.carries.getSurface().isWalkable() ? this.carries.getPosition2D() : this.getPosition2D() // XXX Find walkable drop target surface
        const floorPosition = this.carries.worldMgr.sceneMgr.getFloorPosition(dropTarget)
        this.carries.setPosition(floorPosition)
        this.carries.worldMgr.sceneMgr.addSceneEntity(this.carries.sceneEntity)
        const carriedEntity = this.carries
        this.carries = undefined
        return [carriedEntity]
    }

    private work(elapsedMs: number) {
        if (this.job?.jobState !== JOB_STATE.incomplete) {
            this.stopJob()
            return
        }
        const grabbedJobItem = this.grabJobItem(elapsedMs, this.job.carryItem)
        if (!grabbedJobItem) return
        const workplaceReached = this.moveToClosestTarget(this.job.getWorkplace(this), elapsedMs) === MOVE_STATE.targetReached
        if (!workplaceReached) return
        if (!this.job.isReadyToComplete()) {
            this.sceneEntity.setAnimation(this.getDefaultAnimationName())
            return
        }
        const workActivity = this.job.getWorkActivity() || this.getDefaultAnimationName()
        if (!this.workAudioId && this.job.workSoundRaider) {
            this.workAudioId = this.worldMgr.sceneMgr.addPositionalAudio(this.sceneEntity, this.job.workSoundRaider, this.job.getExpectedTimeLeft() !== undefined)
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
            const focusPoint = this.job?.getWorkplace(this)?.focusPoint
            if (focusPoint) this.sceneEntity.headTowards(focusPoint)
            this.sceneEntity.setAnimation(workActivity, () => {
                this.completeJob()
            }, this.job.getExpectedTimeLeft())
        }
    }

    private fight(elapsedMs: number) {
        this.stopJob()
        this.worldMgr.ecs.getComponents(this.entity).get(RaiderInfoComponent).setBubbleTexture('bubbleCallToArms')
        this.scared = false
        const targets = this.worldMgr.entityMgr.getRaiderFightTargets()
        const alarmTarget = this.findShortestPath(targets) // TODO Find closest position where shooting is possible, don't shoot through walls
        if (!alarmTarget?.target.entity) {
            this.sceneEntity.setAnimation(ANIM_ENTITY_ACTIVITY.stand)
            return
        }
        const moveState = this.moveToClosestTargetInternal(alarmTarget.target, elapsedMs)
        if (moveState !== MOVE_STATE.targetReached) {
            if (moveState === MOVE_STATE.targetUnreachable) {
                this.sceneEntity.setAnimation(ANIM_ENTITY_ACTIVITY.stand)
            }
            return
        }
        const targetComponents = this.worldMgr.ecs.getComponents(alarmTarget.target.entity)
        const stats = targetComponents.get(MonsterStatsComponent).stats
        const attacks = [
            {
                tool: RAIDER_TOOL.laser,
                damage: stats.laserDamage,
                weaponStats: GameConfig.instance.weaponTypes.laserShot,
                bulletType: EntityType.LASER_SHOT,
                misc: GameConfig.instance.miscObjects.laserShot
            },
            {
                tool: RAIDER_TOOL.freezerGun,
                damage: stats.freezerDamage,
                weaponStats: GameConfig.instance.weaponTypes.freezer,
                bulletType: EntityType.FREEZER_SHOT,
                misc: GameConfig.instance.miscObjects.freezer
            },
            {
                tool: RAIDER_TOOL.pusherGun,
                damage: stats.pusherDamage,
                weaponStats: GameConfig.instance.weaponTypes.pusher,
                bulletType: EntityType.PUSHER_SHOT,
                misc: GameConfig.instance.miscObjects.pusher
            },
        ].filter((a) => this.hasTool(a.tool)).sort((l, r) => r.damage - l.damage)
        if (attacks.length < 1) {
            console.warn('Could not shoot at monster')
            this.sceneEntity.setAnimation(ANIM_ENTITY_ACTIVITY.stand)
            return
        }
        const attack = attacks[0]
        if (this.weaponCooldown <= 0) {
            const gunPos = this.getPosition()
            gunPos.y += 10
            const targetPos = targetComponents.get(PositionComponent)
            const targetLocation = targetPos.getPosition2D()
            const bulletAnim = this.worldMgr.sceneMgr.addMiscAnim(attack.misc, gunPos, 0, true)
            bulletAnim.lookAt(targetPos.position)
            const bulletEntity = this.worldMgr.ecs.addEntity()
            this.worldMgr.ecs.addComponent(bulletEntity, new BulletComponent(bulletAnim, targetLocation, attack.bulletType))
            this.worldMgr.entityMgr.addEntity(bulletEntity, attack.bulletType)
            this.weaponCooldown = attack.weaponStats.rechargeTimeMs
            this.sceneEntity.headTowards(targetLocation)
            this.sceneEntity.setAnimation(RAIDER_ACTIVITY.shoot, () => {
                this.sceneEntity.setAnimation(ANIM_ENTITY_ACTIVITY.stand)
            })
        }
    }

    private completeJob() {
        if (this.workAudioId) EventBroker.publish(new SceneAudioRemoveEvent(this.workAudioId))
        this.workAudioId = undefined
        this.job?.onJobComplete(this)
        this.sceneEntity.setAnimation(this.getDefaultAnimationName())
        if (this.job?.jobState === JOB_STATE.incomplete) return
        if (this.job) this.job.unAssign(this)
        this.job = this.followUpJob
        this.followUpJob = undefined
        if (this.job && !GameState.priorityList.isEnabled(this.job.priorityIdentifier)) {
            this.job.unAssign(this)
            this.job = undefined
        }
        this.worldMgr.ecs.getComponents(this.entity).get(RaiderInfoComponent).setBubbleTexture(this.job?.getJobBubble() || 'bubbleIdle')
    }

    private grabJobItem(elapsedMs: number, carryItem: MaterialEntity | undefined): boolean {
        if (this.carries === carryItem) return this.sceneEntity.currentAnimation !== RAIDER_ACTIVITY.collect
        this.dropCarried(true)
        if (!carryItem) return true
        const positionAsPathTarget = PathTarget.fromLocation(carryItem.getPosition2D(), ITEM_ACTION_RANGE_SQ)
        if (this.moveToClosestTarget(positionAsPathTarget, elapsedMs) === MOVE_STATE.targetReached) {
            this.sceneEntity.headTowards(carryItem.getPosition2D())
            this.sceneEntity.setAnimation(RAIDER_ACTIVITY.collect, () => {
                this.sceneEntity.setAnimation(this.getDefaultAnimationName())
            })
            this.carries = carryItem
            this.sceneEntity.pickupEntity(carryItem.sceneEntity)
        }
        return false
    }

    hasTool(tool: RaiderTool) {
        return !tool || this.tools.some((t) => t === tool)
    }

    private hasWeapon(): boolean {
        return [RAIDER_TOOL.freezerGun, RAIDER_TOOL.laser, RAIDER_TOOL.pusherGun].some((w) => this.hasTool(w))
    }

    hasTraining(training: RaiderTraining) {
        return !training || this.trainings.some((t) => t === training)
    }

    addTool(tool: RaiderTool) {
        if (this.hasTool(tool)) return
        if (this.tools.length < this.maxTools()) {
            this.tools.add(tool)
            this.toolsIndex = this.tools.length % this.maxTools()
        } else {
            this.tools[this.toolsIndex] = tool
            this.toolsIndex = (this.toolsIndex + 1) % this.maxTools()
        }
    }

    removeTool(tool: RaiderTool) {
        this.tools.remove(tool)
    }

    addTraining(training: RaiderTraining) {
        this.trainings.add(training)
        if (training === RAIDER_TRAINING.geologist) {
            const scannerRange = this.stats.surveyRadius?.[this.level] ?? 0
            if (scannerRange) this.worldMgr.ecs.addComponent(this.entity, new ScannerComponent(scannerRange))
        }
    }

    isPrepared(job: Job): boolean {
        if (job.requiredTool === RAIDER_TOOL.drill) return this.canDrill(job.surface)
        return this.hasTool(job.requiredTool) && this.hasTraining(job.requiredTraining) && this.hasCapacity()
    }

    canDrill(surface: Surface | undefined): boolean {
        return !!surface && this.getDrillTimeSeconds(surface) > 0
    }

    hasCapacity(): boolean {
        return !this.carries
    }

    getCarryCapacity(): number {
        return 1
    }

    isReadyToTakeAJob(): boolean {
        return !this.job && !this.selected && !this.vehicle && this.canBeScared()
    }

    canBeScared() {
        return !this.isInBeam() && !this.slipped && !this.vehicle && !this.scared && !this.thrown && !this.resting && !(GameState.alarmMode && this.hasWeapon())
    }

    maxTools(): number {
        return this.stats.numOfToolsCanCarry[this.level] ?? 2
    }

    getRepairValue(): number {
        return this.stats.repairValue[this.level] || 0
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
        if (this.carries) {
            const carriedPositionComponent = this.worldMgr.ecs.getComponents(this.carries.entity).getOptional(PositionComponent)
            if (carriedPositionComponent) {
                this.carries.sceneEntity.getWorldPosition(carriedPositionComponent.position)
                carriedPositionComponent.surface = this.worldMgr.sceneMgr.terrain.getSurfaceFromWorld(carriedPositionComponent.position)
                carriedPositionComponent.markDirty()
            }
        }
    }

    getSurface(): Surface {
        return this.worldMgr.ecs.getComponents(this.entity).get(PositionComponent).surface
    }
}
