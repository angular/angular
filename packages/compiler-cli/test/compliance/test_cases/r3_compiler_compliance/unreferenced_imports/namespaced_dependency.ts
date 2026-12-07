import {Component, ViewChild} from '@angular/core';
import {LibDirective, LibModule} from 'library';

// The compiled component refers to the directive through a generated namespace import of the
// library, which is not a reference to the author's import of the directive. That import is only
// used as the type of the query.
@Component({
  selector: 'my-cmp',
  template: '<lib-dir #dir></lib-dir>',
  imports: [LibModule],
})
export class MyCmp {
  @ViewChild('dir') dir?: LibDirective;
}
