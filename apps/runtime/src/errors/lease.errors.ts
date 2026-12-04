
/**
 * Task Lease 业务异常
 */

export class InvalidTaskLeaseError extends Error {

    constructor(message: string) {

        super(message);

        this.name = 'InvalidTaskLeaseError';
    }
}
