// tslint:disable

import {Input} from '@angular/core';

export class TestCmp {
  @Input() testParenthesisInput = false;
  @Input() notMutated = true;
  @Input() nullishAssigned: boolean | null = null;
  @Input() nullishAssignedInMethod: {foo?: string} | undefined;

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
