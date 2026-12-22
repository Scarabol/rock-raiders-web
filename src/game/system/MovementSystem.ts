import { Vector2 } from 'three'
import { AbstractGameSystem, ECS, FilteredEntities } from '../ECS'
import { PositionComponent } from '../component/PositionComponent'
import { NATIVE_UPDATE_INTERVAL, TILESIZE } from '../../params'
import { WorldTargetComponent } from '../component/WorldTargetComponent'
import { MovableStatsComponent } from '../component/MovableStatsComponent'
import { AnimatedSceneEntityComponent } from '../component/AnimatedSceneEntityComponent'
import { ANIM_ENTITY_ACTIVITY } from '../model/anim/AnimationActivity'
import { EntityPushedComponent } from '../component/EntityPushedComponent'
import { HeadingComponent } from '../component/HeadingComponent'
import { MonsterStatsComponent } from '../component/MonsterStatsComponent'
import { EntityType } from '../model/EntityType'
import { WorldManager } from '../WorldManager'
import { Terrain } from '../terrain/Terrain'

const COLLISION_MARGIN = 0.0001

export class MovementSystem extends AbstractGameSystem {
    readonly movableEntities: FilteredEntities = this.addEntityFilter(PositionComponent, WorldTargetComponent, MovableStatsComponent)

    constructor(readonly worldMgr: WorldManager) {
        super()
    }

    update(ecs: ECS, elapsedMs: number): void {
        for (const [entity, components] of this.movableEntities) {
            try {
                const positionComponent = components.get(PositionComponent)
                if (!positionComponent.isDiscovered()) continue
                const worldTargetComponent = components.get(WorldTargetComponent)
                const movableComponent = components.get(MovableStatsComponent)
                const terrain = this.worldMgr.sceneMgr.terrain
                const targetWorld = terrain.getFloorPosition(worldTargetComponent.position)
                targetWorld.y += positionComponent.floorOffset
                const step = targetWorld.clone().sub(positionComponent.position)
                const entitySpeed = movableComponent.getSpeed(positionComponent.surface.surfaceType.isPath, positionComponent.surface.surfaceType.hasRubble) * elapsedMs / NATIVE_UPDATE_INTERVAL
                const sceneEntityComponent = components.getOptional(AnimatedSceneEntityComponent)
                if (targetWorld.distanceToSquared(positionComponent.position) <= worldTargetComponent.radiusSq) {
                    ecs.removeComponent(entity, WorldTargetComponent)
                    ecs.removeComponent(entity, HeadingComponent)
                    ecs.removeComponent(entity, EntityPushedComponent)
                    if (positionComponent.surface.wallType && movableComponent.stats.randomEnterWall) {
                        this.worldMgr.entityMgr.removeEntity(entity)
                        ecs.removeEntity(entity)
                        if (sceneEntityComponent) this.worldMgr.sceneMgr.disposeSceneEntity(sceneEntityComponent.sceneEntity)
                    } else if (sceneEntityComponent) {
                        sceneEntityComponent.sceneEntity.setAnimation(sceneEntityComponent.sceneEntity.carriedByIndex.size > 0 ? ANIM_ENTITY_ACTIVITY.standCarry : ANIM_ENTITY_ACTIVITY.stand)
                    }
                } else if (entitySpeed > 0) {
                    step.clampLength(0, entitySpeed)
                    const targetPos = positionComponent.position.clone().add(step)
                    if (components.has(EntityPushedComponent) && components.has(MonsterStatsComponent)) {
                        const start = positionComponent.getPosition2D()
                        const { end, blockedX, blockedY } = this.slidePushedMonster(
                            terrain, start, new Vector2(step.x, step.z), movableComponent.stats.enterToolStore,
                        )
                        if (end.equals(start)) {
                            ecs.removeComponent(entity, WorldTargetComponent)
                            ecs.removeComponent(entity, HeadingComponent)
                            ecs.removeComponent(entity, EntityPushedComponent)
                            continue
                        }
                        targetPos.x = end.x
                        targetPos.z = end.y
                        targetPos.y = terrain.getFloorPosition(end).y + positionComponent.floorOffset
                        if (blockedX) worldTargetComponent.position.x = end.x
                        if (blockedY) worldTargetComponent.position.y = end.y
                    }
                    const targetSurface = terrain.getSurfaceFromWorld(targetPos)
                    if (!targetSurface.wallType || movableComponent.stats.randomEnterWall) {
                        positionComponent.position.copy(targetPos)
                        positionComponent.surface = targetSurface
                        positionComponent.markDirty()
                        if (sceneEntityComponent) {
                            sceneEntityComponent.sceneEntity.setAnimation(sceneEntityComponent.sceneEntity.carriedByIndex.size > 0 ? ANIM_ENTITY_ACTIVITY.carry : ANIM_ENTITY_ACTIVITY.route)
                        }
                    } else {
                        // TODO Move entity along the wall until there is no other option
                        ecs.removeComponent(entity, WorldTargetComponent)
                        ecs.removeComponent(entity, HeadingComponent)
                        ecs.removeComponent(entity, EntityPushedComponent)
                    }
                } else {
                    console.warn(`Entity ${entity} speed (${entitySpeed}) is zero or less`)
                }
            } catch (e) {
                console.error(e)
            }
        }
    }

    private slidePushedMonster(terrain: Terrain, start: Vector2, movement: Vector2, enterToolStore: boolean): {
        end: Vector2, blockedX: boolean, blockedY: boolean
    } {
        const position = start.clone()
        const remaining = movement.clone()
        let blockedX = false
        let blockedY = false
        const isBlocked = (x: number, y: number) => {
            const surface = terrain.getSurfaceOrNull(x, y)
            const building = surface?.building
            return !surface || !!surface.wallType || !!building
                && (building.entityType !== EntityType.TOOLSTATION || !enterToolStore)
                && (surface === building.primarySurface || surface === building.secondarySurface)
        }

        while (remaining.x !== 0 || remaining.y !== 0) {
            let tileX = Math.floor(position.x / TILESIZE)
            let tileY = Math.floor(position.y / TILESIZE)
            const dirX = Math.sign(remaining.x)
            const dirY = Math.sign(remaining.y)
            const deltaX = dirX ? TILESIZE / Math.abs(remaining.x) : Infinity
            const deltaY = dirY ? TILESIZE / Math.abs(remaining.y) : Infinity
            let nextX = dirX ? ((tileX + (dirX > 0 ? 1 : 0)) * TILESIZE - position.x) / remaining.x : Infinity
            let nextY = dirY ? ((tileY + (dirY > 0 ? 1 : 0)) * TILESIZE - position.y) / remaining.y : Infinity
            let hit = false

            while (Math.min(nextX, nextY) <= 1) {
                const crossX = nextX <= nextY
                const crossY = nextY <= nextX
                let blockX = crossX && isBlocked(tileX + dirX, tileY)
                let blockY = crossY && isBlocked(tileX, tileY + dirY)
                if (crossX && crossY && !blockX && !blockY && isBlocked(tileX + dirX, tileY + dirY)) {
                    if (Math.abs(remaining.x) >= Math.abs(remaining.y)) blockY = true
                    else blockX = true
                }
                if (blockX || blockY) {
                    const fraction = Math.min(nextX, nextY)
                    position.addScaledVector(remaining, fraction)
                    remaining.multiplyScalar(1 - fraction)
                    if (blockX) {
                        blockedX = true
                        position.x -= dirX * Math.min(COLLISION_MARGIN, Math.abs(position.x - start.x))
                        remaining.x = 0
                    }
                    if (blockY) {
                        blockedY = true
                        position.y -= dirY * Math.min(COLLISION_MARGIN, Math.abs(position.y - start.y))
                        remaining.y = 0
                    }
                    hit = true
                    break
                }
                if (crossX) {
                    tileX += dirX
                    nextX += deltaX
                }
                if (crossY) {
                    tileY += dirY
                    nextY += deltaY
                }
            }
            if (!hit) {
                position.add(remaining)
                break
            }
        }
        return { end: position, blockedX, blockedY }
    }
}
