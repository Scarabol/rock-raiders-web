import { Vector2 } from 'three'
import { PriorityList } from '../../gui/toppanel/PriorityList'
import { BRICK_ORE_VALUE, DEV_MODE } from '../../params'
import { GameEntity } from '../ECS'
import { SaveGameRaider } from '../../resource/SaveGameManager'

export enum ClickOnly {
    ANY,
    DISALLOW_ALL,
    MAP,
    OBJECTS,
    CALL_TO_ARMS,
}

export class GameState {
    static gameSpeedMultiplier: number = 1
    static numCrystal: number = 0
    static numOre: number = 0
    static numBrick: number = 0
    static usedCrystals: number = 0
    static dischargedCrystals: number = 0
    static airLevel: number = 1 // air level in percent from 0 to 1.0
    static totalCrystals: number = 0
    static totalOres: number = 0
    static totalDiggables: number = 0
    static remainingDiggables: number = 0
    static discoveredCaverns: number = 0
    static hiddenObjectsFound: number = 0
    static alarmMode: boolean = false
    static showObjInfo: boolean = false
    static monsterCongregation: Vector2 | undefined
    static priorityList: PriorityList = new PriorityList()
    static tutoBlockClicks: Map<number, number> = new Map()
    static noMultiSelect: boolean = false
    static monsterAttackBuildings: boolean = true
    static monsterAttackPowerStation: boolean = false
    static clickOnly: ClickOnly = ClickOnly.ANY
    static isBirdView: boolean = true
    static unassignedTeam: SaveGameRaider[] = []
    static raiderSaveGameMap: Map<GameEntity, SaveGameRaider> = new Map()

    static reset() {
        this.gameSpeedMultiplier = 1
        this.numCrystal = this.getDevParam('numCrystal', 0)
        this.numOre = this.getDevParam('numOre', 0)
        this.numBrick = this.getDevParam('numBrick', 0)
        this.usedCrystals = 0
        this.dischargedCrystals = 0
        this.airLevel = 1
        this.totalCrystals = 0
        this.totalOres = 0
        this.totalDiggables = 0
        this.remainingDiggables = 0
        this.discoveredCaverns = 0
        this.hiddenObjectsFound = 0
        this.alarmMode = false
        this.monsterCongregation = undefined
        this.priorityList = new PriorityList()
        this.tutoBlockClicks = new Map()
        this.noMultiSelect = false
        this.monsterAttackBuildings = true
        this.monsterAttackPowerStation = false
        this.clickOnly = ClickOnly.ANY
        this.isBirdView = true
        this.unassignedTeam.length = 0
        this.raiderSaveGameMap = new Map()
    }

    static getDevParam(paramName: string, fallback: number): number {
        if (!DEV_MODE) return fallback
        const params = new URLSearchParams(window.location.search)
        return Number(params.get(paramName)) || fallback
    }

    static isGuiClickAllowed(): boolean {
        return this.clickOnly === ClickOnly.ANY
    }

    static isWorldClickAllowed(): boolean {
        return this.clickOnly !== ClickOnly.CALL_TO_ARMS
    }

    static isWorldDragSelectionAllowed(): boolean {
        return this.isWorldClickAllowed() && this.clickOnly !== ClickOnly.DISALLOW_ALL
    }

    static isObjectPointerRequired(): boolean {
        return this.clickOnly !== ClickOnly.ANY && this.clickOnly !== ClickOnly.CALL_TO_ARMS
    }

    static get numOreValue(): number {
        return this.numOre + this.numBrick * BRICK_ORE_VALUE
    }
}
