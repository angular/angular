// tslint:disable

import {Input} from '@angular/core';

export class TestCmp {
  @Input() testParenthesisInput = false;
  @Input() notMutated = true;
  @Input() nullishAssigned: boolean | null = null;
  @Input() nullishAssignedInMethod: {foo?: string} | undefined;
  @Input() postfixIncremented = 0;
  @Input() prefixDecremented = 0;
  @Input() nonNullIncremented: number | undefined = 0;
  @Input() onlyNegated = 0;

  testIncrementAndDecrement() {
    this.postfixIncremented++;
    --this.prefixDecremented;
    this.nonNullIncremented!++;
    return -this.onlyNegated;
  }

  testNullishAssignment() {
    this.nullishAssigned ??= true;
  }

  testNullishAssignmentWithPropertyWrite() {
    this.nullishAssignedInMethod ??= {};
    this.nullishAssignedInMethod.foo ??= 'x';
  }

  testParenthesis() {
    // prettier-ignore
    ((this.testParenthesisInput)) = true;
  }

  testNotMutated() {
    let fixture: boolean;
    fixture = this.notMutated;
  }
}
