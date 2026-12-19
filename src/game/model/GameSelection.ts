import { SoundManager } from '../../audio/SoundManager'
import { SELECT_PANEL_TYPE, SelectPanelType } from '../../event/LocalEvents'
import { BuildingEntity } from './building/BuildingEntity'
import { DrillJob } from './job/surface/DrillJob'
import { ClearRubbleJob } from './job/surface/ClearRubbleJob'
import { GetToolJob } from './job/raider/GetToolJob'
import { Surface } from '../terrain/Surface'
import { MaterialEntity } from './material/MaterialEntity'
import { Raider } from './raider/Raider'
import { RAIDER_TOOL } from './raider/RaiderTool'
import { VehicleEntity } from './vehicle/VehicleEntity'
import { SelectionFrameComponent } from '../component/SelectionFrameComponent'
import { VehicleUpgrade } from './vehicle/VehicleUpgrade'
import { UpgradeVehicleJob } from './job/UpgradeVehicleJob'
import { GameEntity } from '../ECS'

export class GameSelection {
    surface: Surface | undefined
    building: BuildingEntity | undefined
    raiders: Raider[] = []
    vehicles: VehicleEntity[] = []
    fence: MaterialEntity | undefined
    doubleSelect: BuildingEntity | VehicleEntity | undefined
    primarySelect: Raider | VehicleEntity | undefined

    isEmpty(): boolean {
        return !this.surface && !this.building && this.raiders.length < 1 && this.vehicles.length < 1 && !this.fence
    }

    deselectAll() {
        for (const r of this.raiders) r.deselect()
        this.raiders = []
        for (const v of this.vehicles) v.deselect()
        this.vehicles = []
        this.building?.deselect()
        this.building = undefined
        this.surface?.deselect()
        this.surface = undefined
        this.doubleSelect = undefined
        this.fence?.worldMgr.ecs.getComponents(this.fence.entity).getOptional(SelectionFrameComponent)?.deselect()
        this.fence = undefined
        this.primarySelect = undefined
    }

    canMove(): boolean {
        return this.raiders.length > 0 || this.vehicles.some((v) => !!v.driver)
    }

    set(selection: GameSelection) {
        this.doubleSelect = undefined // XXX refactor this only reset if needed
        let added = false
        added = this.syncRaiderSelection(this.raiders, selection.raiders) || added
        added = this.syncVehicleSelection(this.vehicles, selection.vehicles) || added
        if (this.building !== selection.building) {
            this.building?.deselect()
            if (selection.building?.isInSelection()) {
                this.building = selection.building
                if (this.building.select()) added = true
            } else {
                this.building = undefined
            }
        } else if (this.building?.stats.canDoubleSelect) {
            if (this.building.doubleSelect()) {
                this.doubleSelect = this.building
                added = true
            }
        }
        if (this.fence !== selection.fence) {
            this.fence?.worldMgr.ecs.getComponents(this.fence.entity).getOptional(SelectionFrameComponent)?.deselect()
            this.fence = selection.fence
            if (selection.fence) {
                const selectionFrameComponent = selection.fence.worldMgr.ecs.getComponents(selection.fence.entity).get(SelectionFrameComponent)
                added = !selectionFrameComponent.isSelected()
                selectionFrameComponent.select()
            }
        }
        if (this.surface !== selection.surface) {
            this.surface?.deselect()
            if (selection.surface?.isInSelection()) {
                this.surface = selection.surface
                if (this.surface.select()) added = true
            } else {
                this.surface = undefined
            }
        }
        if (added) SoundManager.playSfxSound('SFX_Okay')
    }

    private syncRaiderSelection(before: Raider[], after: Raider[]): boolean {
        let added = false
        const deselected = before.filter((r) => {
            const deselected = after.indexOf(r) === -1
            if (deselected) r.deselect()
            return deselected
        })
        this.primarySelect = after[0]
        for (const r of after) {
            if (before.indexOf(r) === -1) {
                if (r.select(this.primarySelect === r)) {
                    before.push(r)
                    added = true
                }
            }
        }
        for (const r of deselected) before.remove(r)
        return added
    }

    private syncVehicleSelection(before: VehicleEntity[], after: VehicleEntity[]): boolean {
        let added = false
        const deselected = before.filter((v) => {
            const deselected = after.indexOf(v) === -1
            if (deselected) v.deselect()
            return deselected
        })
        if (!this.primarySelect) this.primarySelect = after[0]
        for (const v of after) {
            if (before.indexOf(v) === -1) {
                if (v.select(this.primarySelect === v)) {
                    before.push(v)
                    added = true
                }
            } else if (v.stats.canDoubleSelect && !!v.driver) {
                if (v.doubleSelect()) {
                    this.doubleSelect = v
                    added = true
                }
            }
        }
        for (const r of deselected) before.remove(r)
        return added
    }

    getSelectPanelType(): SelectPanelType {
        if (this.raiders.length > 0) {
            return SELECT_PANEL_TYPE.raider
        } else if (this.vehicles.length > 0) {
            return SELECT_PANEL_TYPE.vehicle
        } else if (this.building) {
            return SELECT_PANEL_TYPE.building
        } else if (this.surface) {
            return SELECT_PANEL_TYPE.surface
        } else if (this.fence) {
            return SELECT_PANEL_TYPE.fence
        }
        return SELECT_PANEL_TYPE.none
    }

    assignDrillJob(job: DrillJob) {
        if (!job) return
        for (const r of this.raiders) {
            if (!r.hasTool(job.requiredTool)) {
                const pathToToolstation = r.findShortestPath(r.worldMgr.entityMgr.getGetToolTargets())
                if (pathToToolstation) r.setJob(new GetToolJob(r.worldMgr.entityMgr, job.requiredTool, pathToToolstation.target.building), job)
            } else if (r.canDrill(job.surface)) {
                r.setJob(job)
            }
        }
        for (const v of this.vehicles) {
            if (v.isPrepared(job)) v.setJob(job)
        }
    }

    assignClearRubbleJob(job: ClearRubbleJob) {
        if (!job) return
        for (const r of this.raiders) {
            if (!r.hasTool(job.requiredTool)) {
                const pathToToolstation = r.findShortestPath(r.worldMgr.entityMgr.getGetToolTargets())
                if (pathToToolstation) r.setJob(new GetToolJob(r.worldMgr.entityMgr, job.requiredTool, pathToToolstation.target.building), job)
            } else {
                r.setJob(job)
            }
        }
        for (const v of this.vehicles) {
            if (v.isPrepared(job)) v.setJob(job)
        }
    }

    assignCarryJob(material: MaterialEntity) {
        if (!material) return
        const job = material.setupCarryJob()
        const entity = [...this.vehicles, ...this.raiders].find((e) => e.hasCapacity())
            || [...this.vehicles, ...this.raiders].find((e) => e.getCarryCapacity() > 0)
        if (entity) {
            entity.setJob(job)
            if (job.fulfiller === entity) job.manuallyAssigned = true
        }
    }

    assignUpgradeJob(upgrade: VehicleUpgrade) {
        if (!upgrade) return
        for (const v of this.vehicles) if (v.canUpgrade(upgrade)) v.setJob(new UpgradeVehicleJob(v.worldMgr, v, upgrade))
    }

    assignCompleteSurfaceJob(surface: Surface) {
        const job = surface.setupCompleteSurfaceJob()
        if (!job) return
        [...this.raiders, ...this.vehicles].find((e) => e.isPrepared(job))?.setJob(job)
    }

    canDrill(surface: Surface): boolean {
        return this.raiders.some((r) => r.canDrill(surface)) || this.vehicles.some((v) => v.canDrill(surface))
    }

    canClear(): boolean {
        return this.raiders.some((r) => r.hasTool(RAIDER_TOOL.shovel)) || this.vehicles.some((v) => v.canClear())
    }

    canPickup(): boolean {
        return this.raiders.some((r) => r.getCarryCapacity() > 0) || this.vehicles.some((v) => v.getCarryCapacity() > 0)
    }

    getPrimarySelected(): Raider | VehicleEntity | undefined {
        return this.primarySelect
    }

    hasOnlyOneRaider(): GameEntity | undefined {
        if (!this.surface && !this.building && this.raiders.length === 1 && this.vehicles.length === 0 && !this.fence && !this.doubleSelect) {
            return this.raiders[0].entity
        } else {
            return undefined
        }
    }
}
