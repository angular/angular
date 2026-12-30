/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import * as ts from 'typescript/lib/tsserverlibrary';

import {Session} from '../session';

describe('Session.getDefaultProjectForScriptInfo', () => {
  const configFileName = '/project/tsconfig.json';
  let existingFiles: Set<string>;
  let defaultProject: ts.server.Project | null;
  let configuredProject: ts.server.Project;
  let openClientFile: jasmine.Spy;
  let fileExists: jasmine.Spy;
  let session: Session;

  beforeEach(() => {
    existingFiles = new Set<string>();
    defaultProject = null;
    configuredProject = {
      projectKind: ts.server.ProjectKind.Configured,
    } as ts.server.Project;
    openClientFile = jasmine.createSpy('openClientFile').and.callFake((fileName: string) => ({
      configFileName: existingFiles.has(fileName) ? configFileName : undefined,
    }));
    fileExists = jasmine
      .createSpy('fileExists')
      .and.callFake((fileName: string) => existingFiles.has(fileName));
    const projectService = {
      getDefaultProjectForFile: () => defaultProject,
      openClientFile,
      findProject: () => configuredProject,
      toPath: (fileName: string) => fileName,
      openFiles: new Set<string>(),
      getScriptInfo: () => undefined,
    };
    session = Object.assign(Object.create(Session.prototype), {
      host: {fileExists},
      projectService,
      error: jasmine.createSpy('error'),
    });
  });

  function makeScriptInfo(fileName: string): ts.server.ScriptInfo {
    return {
      fileName,
      detachAllProjects: jasmine.createSpy('detachAllProjects'),
      attachToProject: jasmine.createSpy('attachToProject'),
    } as unknown as ts.server.ScriptInfo;
  }

  it('should not open a deleted TS file on repeated lookups', () => {
    const info = makeScriptInfo('/project/deleted.ts');

    expect(session.getDefaultProjectForScriptInfo(info)).toBeNull();
    expect(session.getDefaultProjectForScriptInfo(info)).toBeNull();

    expect(fileExists).toHaveBeenCalledTimes(2);
    expect(openClientFile).not.toHaveBeenCalled();
  });

  it('should recover once a missing TS file is created and then use the configured project', () => {
    const fileName = '/project/restored.ts';
    const info = makeScriptInfo(fileName);

    expect(session.getDefaultProjectForScriptInfo(info)).toBeNull();
    expect(openClientFile).not.toHaveBeenCalled();

    existingFiles.add(fileName);
    expect(session.getDefaultProjectForScriptInfo(info)).toBe(configuredProject);
    expect(openClientFile).toHaveBeenCalledOnceWith(fileName);
    expect(info.detachAllProjects).toHaveBeenCalledTimes(1);
    expect(info.attachToProject).toHaveBeenCalledWith(configuredProject);

    defaultProject = configuredProject;
    expect(session.getDefaultProjectForScriptInfo(info)).toBe(configuredProject);
    expect(fileExists).toHaveBeenCalledTimes(2);
    expect(openClientFile).toHaveBeenCalledTimes(1);
  });

  it('should still attempt to open a missing external template', () => {
    const templatePath = '/project/missing.component.html';
    const info = makeScriptInfo(templatePath);

    expect(session.getDefaultProjectForScriptInfo(info)).toBeNull();
    expect(openClientFile).toHaveBeenCalledOnceWith(templatePath);
  });
});
