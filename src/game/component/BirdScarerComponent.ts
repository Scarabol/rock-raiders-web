import { AbstractGameComponent } from '../ECS'
import { Vector2 } from 'three'

export class BirdScarerComponent extends AbstractGameComponent {
    constructor(readonly position2D: Vector2) {
        super()
    }
}
