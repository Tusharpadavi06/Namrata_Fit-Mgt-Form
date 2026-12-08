/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './components/ui/tabs';
import { Button } from './components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './components/ui/card';
import { LogIn, LogOut, User as UserIcon, FileText, Users } from 'lucide-react';
import { FormTab } from './components/FormTab';
import { ManageModelsTab } from './components/ManageModelsTab';
import { HistoryTab } from './components/HistoryTab';
import { ModelResponseView } from './components/ModelResponseView';
import { GoogleSheetsStatusButton } from './components/GoogleSheetsModal';
import { Toaster } from './components/ui/sonner';
import { supabase } from './lib/supabase';
import { fetchAllModels, getLocalModels, setLocalModels } from './lib/models-service';
import headerBannerImg from './assets/images/soie_blush_header_models_1796724413168.jpg';

export default function App() {
  const [activeTab, setActiveTab] = useState('form');
  const [modelPool, setModelPool] = useState<any[]>(() => getLocalModels());
  const [loadingModels, setLoadingModels] = useState(false);
  const [urlVersion, setUrlVersion] = useState(0);

  // Function to handle navigating to edit a submission
  const handleEditSubmission = (submissionId: string, round: string) => {
    // Update URL without full reload
    const url = new URL(window.location.href);
    url.searchParams.set('mode', 'edit');
    url.searchParams.set('submissionId', submissionId);
    url.searchParams.set('round', round);
    window.history.pushState({}, '', url);
    
    // Increment version to force remount of FormTab
    setUrlVersion(v => v + 1);
    
    // Switch to form tab
    setActiveTab('form');
  };

  // Fetch model pool once at app level with local cache sync
  const fetchModelPool = async (updatedData?: any[]) => {
    if (updatedData && Array.isArray(updatedData)) {
      setModelPool(updatedData);
      setLocalModels(updatedData);
      setLoadingModels(false);
      return;
    }

    try {
      const models = await fetchAllModels();
      setModelPool(models);
    } catch (error) {
      console.error("Error fetching models at App level:", error);
    } finally {
      setLoadingModels(false);
    }
  };

  useEffect(() => {
    fetchModelPool();
  }, []);

  // Check for parameters in URL
  const query = new URLSearchParams(window.location.search);
  const submissionId = query.get('submissionId');
  const assignmentId = query.get('assignmentId');
  const round = query.get('round');
  const mode = query.get('mode');

  // If viewing a model response link (submissionId + assignmentId, but NOT in edit mode)
  if (submissionId && assignmentId && mode !== 'edit') {
    return (
      <div className="min-h-screen bg-slate-50 p-4 md:p-8">
        <Toaster />
        <div className="max-w-3xl mx-auto">
          <ModelResponseView 
            submissionId={submissionId} 
            assignmentId={assignmentId} 
            round={round || '1'} 
          />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#f5f6f8] font-sans text-slate-900 selection:bg-indigo-100">
      <Toaster />
      
      <main className={`mx-auto pt-4 sm:pt-6 px-3 sm:px-5 md:px-6 pb-20 transition-all duration-300 ${activeTab === 'history' ? 'w-full max-w-[1640px]' : activeTab === 'models' ? 'w-full max-w-5xl' : 'w-full max-w-3xl'}`}>
        <div className="rounded-2xl overflow-hidden bg-white shadow-xs border border-slate-200/90">
          {/* SOIE Brand Header Banner (#efa4a9 background, models left, SOIE logo top-right, Fit Comments Form right) */}
          <div className="relative overflow-hidden border-b border-[#e29399]/60 bg-[#efa4a9] flex flex-col sm:flex-row items-stretch justify-between min-h-[168px] sm:min-h-[200px] md:min-h-[224px]">
            {/* Left / Center-Left: Active Wear, Lounge Wear & Sleep Wear Models */}
            <div className="flex-1 flex items-end justify-center sm:justify-start pl-2 sm:pl-4 pt-2 sm:pt-3 overflow-hidden">
              <img 
                src={headerBannerImg} 
                alt="Active Wear, Lounge Wear, and Sleep Wear Models" 
                className={`w-auto max-w-full object-contain object-bottom block transition-all duration-300 [mask-image:linear-gradient(to_right,black_94%,transparent_100%)] ${activeTab === 'history' ? 'h-40 sm:h-48 md:h-56' : 'h-36 sm:h-44 md:h-52'}`}
                loading="eager"
                referrerPolicy="no-referrer"
              />
            </div>

            {/* Right Side: Medium SOIE Logo at Top-Right Corner & "Fit Comments Form" */}
            <div className="shrink-0 flex flex-row sm:flex-col items-center sm:items-end justify-between px-4 sm:px-6 md:px-8 py-3.5 sm:py-5 gap-3 sm:gap-4 sm:min-w-[230px] md:min-w-[270px]">
              <img
                src="/assets/aistudio/Soie_Logo_b0c116bc.png"
                alt="SOIE Logo"
                className="h-9 sm:h-11 md:h-13 w-auto object-contain select-none"
                loading="eager"
              />
              <div className="text-right sm:mt-auto sm:pb-1">
                <h1 className="text-lg sm:text-xl md:text-2xl font-bold tracking-tight text-[#3b3437] leading-tight whitespace-nowrap">
                  Fit Comments Form
                </h1>
              </div>
            </div>
          </div>
          
          <Tabs value={activeTab} onValueChange={setActiveTab} className="bg-white">
            {/* Clean Workspace Navigation Bar */}
            <div className="px-4 sm:px-6 py-3 border-b border-slate-200 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <TabsList className="bg-slate-100/90 border border-slate-200/80 p-1 h-auto gap-1 rounded-xl w-fit">
                <TabsTrigger 
                  value="form" 
                  className="px-4 sm:px-6 py-2 text-xs sm:text-sm rounded-lg data-[state=active]:bg-white data-[state=active]:text-slate-950 data-[state=active]:shadow-xs text-slate-600 transition-all font-medium whitespace-nowrap"
                >
                  New Fit Request
                </TabsTrigger>
                <TabsTrigger 
                  value="history" 
                  className="px-4 sm:px-6 py-2 text-xs sm:text-sm rounded-lg data-[state=active]:bg-white data-[state=active]:text-slate-950 data-[state=active]:shadow-xs text-slate-600 transition-all font-medium whitespace-nowrap"
                >
                  Submission History
                </TabsTrigger>
                <TabsTrigger 
                  value="models" 
                  className="px-4 sm:px-6 py-2 text-xs sm:text-sm rounded-lg data-[state=active]:bg-white data-[state=active]:text-slate-950 data-[state=active]:shadow-xs text-slate-600 transition-all font-medium whitespace-nowrap"
                >
                  Models ({modelPool.length})
                </TabsTrigger>
              </TabsList>

              <div className="shrink-0">
                <GoogleSheetsStatusButton />
              </div>
            </div>

            <div className={`${activeTab === 'history' ? 'p-4 sm:p-6 bg-slate-50/70' : 'p-4 sm:p-6 bg-slate-50/60'}`}>
              <TabsContent value="form" className="outline-none mt-0">
                <FormTab 
                  key={`${window.location.search}-${urlVersion}`}
                  modelPool={modelPool} 
                  loadingModels={loadingModels} 
                  refreshModels={fetchModelPool} 
                />
              </TabsContent>

              <TabsContent value="history" className="outline-none mt-0">
                <HistoryTab onEdit={handleEditSubmission} />
              </TabsContent>

              <TabsContent value="models" className="outline-none mt-0">
                <ManageModelsTab 
                  modelPool={modelPool} 
                  loadingModels={loadingModels} 
                  onModelsChange={fetchModelPool} 
                />
              </TabsContent>
            </div>
          </Tabs>
        </div>
      </main>

      <footer className="fixed bottom-0 left-0 right-0 bg-white border-t border-slate-200 py-2 px-4 text-center text-[11px] text-slate-500 font-medium md:hidden">
        Sample Fit Management Studio
      </footer>
    </div>
  );
}
